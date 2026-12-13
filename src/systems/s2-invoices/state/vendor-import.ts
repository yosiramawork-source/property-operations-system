import { parseCsv } from '../../../shared/csv.ts';
import { newId } from '../../../shared/ids.ts';
import { collapseWhitespace } from '../../../shared/text.ts';
import type { Db } from '../../../platform/state/db.ts';
import { writeAudit } from '../../../platform/tenancy/tenant-context.ts';
import { normalizeVendorName } from '../../../shared/vendor-name.ts';

/**
 * Loads a tenant's vendor master from CSV (S2 rules §6.2: the master changes
 * through a recorded import, never through hand-written SQL).
 *
 * Columns (header row required, any order, case-insensitive):
 *   name          required  the vendor's name, e.g. "Budi Plumbing Services"
 *   aliases       optional  other names on invoices or in S1 assignments, separated by ";"
 *   emails        optional  addresses invoices come from, separated by ";"
 *   external_ref  optional  the vendor's id in the client's accounting system
 *
 * One name must point to exactly one vendor: an alias that equals another
 * vendor's name or alias is refused, and so is an address another vendor has.
 * Re-importing the same file changes nothing. Dry-run unless `apply`.
 */
export type VendorImportResult = {
  applied: boolean;
  rows: number;
  inserted: number;
  updated: number;
  unchanged: number;
  failed: { line: number; reason: string }[];
};

const KNOWN_COLUMNS = ['name', 'aliases', 'emails', 'external_ref'] as const;
type Column = (typeof KNOWN_COLUMNS)[number];

type ValidRow = {
  line: number;
  name: string;
  normalized: string;
  aliases: string[];
  normalizedAliases: string[];
  emails: string[];
  externalRef: string | null;
};

function split(value: string): string[] {
  return [...new Set(value.split(';').map((item) => collapseWhitespace(item)).filter(Boolean))];
}

export async function importVendors(
  db: Db,
  input: { tenantId: string; csv: string; apply: boolean; actor: string },
): Promise<VendorImportResult> {
  const records = parseCsv(input.csv);
  const header = records.shift();
  if (!header) throw new Error('the file is empty');
  const columns = header.fields.map((name) => name.trim().toLowerCase());
  const unknown = columns.filter((name) => !(KNOWN_COLUMNS as readonly string[]).includes(name));
  if (unknown.length > 0) throw new Error(`unknown column(s): ${unknown.join(', ')}. Allowed: ${KNOWN_COLUMNS.join(', ')}`);
  if (!columns.includes('name')) throw new Error('missing required column: name');
  if (new Set(columns).size !== columns.length) throw new Error('a column appears twice in the header');

  const tenant = await db.query('SELECT id FROM tenants WHERE id = $1', [input.tenantId]);
  if (tenant.length === 0) throw new Error(`tenant ${input.tenantId} does not exist`);

  const failed: VendorImportResult['failed'] = [];
  const valid: ValidRow[] = [];
  const nameOwner = new Map<string, number>();
  const emailOwner = new Map<string, number>();

  for (const record of records) {
    if (record.fields.length !== columns.length) {
      failed.push({ line: record.line, reason: `expected ${columns.length} fields, got ${record.fields.length}` });
      continue;
    }
    const value = (column: Column): string => {
      const index = columns.indexOf(column);
      return index === -1 ? '' : collapseWhitespace(record.fields[index]!);
    };
    const name = value('name');
    const normalized = normalizeVendorName(name);
    if (name === '' || normalized === '') {
      failed.push({ line: record.line, reason: 'name is empty' });
      continue;
    }
    if (name.length > 200) {
      failed.push({ line: record.line, reason: 'name is longer than 200 characters' });
      continue;
    }
    const aliases = split(value('aliases'));
    const normalizedAliases = [...new Set(aliases.map(normalizeVendorName).filter((alias) => alias !== '' && alias !== normalized))];
    const emails = split(value('emails')).map((email) => email.toLowerCase());
    const badEmail = emails.find((email) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email));
    if (badEmail) {
      failed.push({ line: record.line, reason: `not an email address: ${badEmail}` });
      continue;
    }
    const clash = [normalized, ...normalizedAliases].find((n) => nameOwner.has(n));
    if (clash) {
      failed.push({ line: record.line, reason: `the name "${clash}" is already used on line ${nameOwner.get(clash)}` });
      continue;
    }
    const emailClash = emails.find((email) => emailOwner.has(email));
    if (emailClash) {
      failed.push({ line: record.line, reason: `${emailClash} is already used on line ${emailOwner.get(emailClash)}` });
      continue;
    }
    for (const n of [normalized, ...normalizedAliases]) nameOwner.set(n, record.line);
    for (const email of emails) emailOwner.set(email, record.line);
    valid.push({ line: record.line, name, normalized, aliases, normalizedAliases, emails, externalRef: value('external_ref') || null });
  }

  const result: VendorImportResult = {
    applied: input.apply,
    rows: records.length,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    failed,
  };

  const write = async (tx: Db): Promise<void> => {
    for (const row of valid) {
      // Names already owned by a different vendor in the database are refused too.
      const owners = await tx.query<{ id: string; normalized_name: string }>(
        `SELECT id, normalized_name FROM s2_vendors
          WHERE tenant_id = $1 AND normalized_name <> $2
            AND (normalized_name = ANY($3::text[]) OR normalized_aliases && $3::text[])`,
        [input.tenantId, row.normalized, [row.normalized, ...row.normalizedAliases]],
      );
      if (owners[0]) {
        failed.push({ line: row.line, reason: `a name is already used by vendor "${owners[0].normalized_name}"` });
        continue;
      }
      const existing = await tx.query<{ id: string; name: string; aliases: string[]; external_ref: string | null }>(
        'SELECT id, name, aliases, external_ref FROM s2_vendors WHERE tenant_id = $1 AND normalized_name = $2',
        [input.tenantId, row.normalized],
      );
      let vendorId: string;
      if (!existing[0]) {
        vendorId = newId('s2vnd');
        await tx.query(
          `INSERT INTO s2_vendors (id, tenant_id, name, normalized_name, aliases, normalized_aliases, source, external_ref)
           VALUES ($1,$2,$3,$4,$5,$6,'csv',$7)`,
          [vendorId, input.tenantId, row.name, row.normalized, row.aliases, row.normalizedAliases, row.externalRef],
        );
        result.inserted += 1;
      } else {
        vendorId = existing[0].id;
        const same =
          existing[0].name === row.name &&
          JSON.stringify(existing[0].aliases) === JSON.stringify(row.aliases) &&
          existing[0].external_ref === row.externalRef;
        if (same) {
          result.unchanged += 1;
        } else {
          await tx.query(
            `UPDATE s2_vendors SET name = $3, aliases = $4, normalized_aliases = $5, external_ref = $6, updated_at = now()
              WHERE tenant_id = $1 AND id = $2`,
            [input.tenantId, vendorId, row.name, row.aliases, row.normalizedAliases, row.externalRef],
          );
          result.updated += 1;
        }
      }
      for (const email of row.emails) {
        const taken = await tx.query<{ vendor_id: string }>(
          'SELECT vendor_id FROM s2_vendor_emails WHERE tenant_id = $1 AND email = $2',
          [input.tenantId, email],
        );
        if (taken[0] && taken[0].vendor_id !== vendorId) {
          failed.push({ line: row.line, reason: `${email} already belongs to another vendor` });
          continue;
        }
        if (!taken[0]) {
          await tx.query('INSERT INTO s2_vendor_emails (id, tenant_id, vendor_id, email) VALUES ($1,$2,$3,$4)', [
            newId('s2vem'),
            input.tenantId,
            vendorId,
            email,
          ]);
        }
      }
    }
  };

  if (!input.apply) {
    // A dry run counts against the database too, then throws the work away.
    try {
      await db.tx(async (tx) => {
        await write(tx);
        throw new DryRun();
      });
    } catch (error) {
      if (!(error instanceof DryRun)) throw error;
    }
    return result;
  }

  await db.tx(async (tx) => {
    await write(tx);
    await writeAudit(tx, {
      tenantId: input.tenantId,
      actorType: 'human',
      actorId: input.actor,
      action: 's2.vendors_imported',
      objectType: 's2_vendors',
      after: { rows: result.rows, inserted: result.inserted, updated: result.updated, failed: result.failed.length },
    });
  });
  return result;
}

class DryRun extends Error {
  constructor() {
    super('dry run');
  }
}

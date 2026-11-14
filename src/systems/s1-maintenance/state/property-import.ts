import { parseCsv } from '../../../shared/csv.ts';
import { newId } from '../../../shared/ids.ts';
import { collapseWhitespace, normalizeAddress } from '../../../shared/text.ts';
import type { Db } from '../../../platform/state/db.ts';
import { writeAudit } from '../../../platform/tenancy/tenant-context.ts';

/**
 * T-E2: load a tenant's property master from CSV.
 *
 * Columns (header row required, any order, case-insensitive):
 *   label    required  building name, e.g. "Harbour View Apartments"
 *   unit     optional  unit identifier, e.g. "4B"; empty for a whole building
 *   address  required  street address; normalised for matching (design §4)
 *   aliases  optional  other names, separated by ";"
 *
 * A bad row is reported with its line number and skipped; the other rows are
 * still imported. Re-importing the same file changes nothing, because rows are
 * keyed by (tenant_id, label, unit) through s1_properties_label_unit_key.
 */
export type PropertyImportResult = {
  applied: boolean;
  rows: number;
  inserted: number;
  updated: number;
  unchanged: number;
  failed: { line: number; reason: string }[];
};

const KNOWN_COLUMNS = ['label', 'unit', 'address', 'aliases'] as const;
type Column = (typeof KNOWN_COLUMNS)[number];
const MAX = { label: 200, unit: 50, address: 300, alias: 200 };

type ValidRow = {
  line: number;
  label: string;
  unit: string | null;
  address: string;
  normalizedAddress: string;
  aliases: string[];
};

class DryRun extends Error {
  readonly result: PropertyImportResult;
  constructor(result: PropertyImportResult) {
    super('dry run');
    this.result = result;
  }
}

export async function importProperties(
  db: Db,
  input: { tenantId: string; csv: string; apply: boolean; actor: string },
): Promise<PropertyImportResult> {
  const records = parseCsv(input.csv);
  const header = records.shift();
  if (!header) throw new Error('the file is empty');

  const columns = header.fields.map((name) => name.trim().toLowerCase());
  const unknown = columns.filter((name) => !(KNOWN_COLUMNS as readonly string[]).includes(name));
  if (unknown.length > 0) {
    throw new Error(`unknown column(s): ${unknown.join(', ')}. Allowed: ${KNOWN_COLUMNS.join(', ')}`);
  }
  for (const required of ['label', 'address'] as const) {
    if (!columns.includes(required)) throw new Error(`missing required column: ${required}`);
  }
  if (new Set(columns).size !== columns.length) throw new Error('a column appears twice in the header');

  const tenant = await db.query('SELECT id FROM tenants WHERE id = $1', [input.tenantId]);
  if (tenant.length === 0) throw new Error(`tenant ${input.tenantId} does not exist`);

  const failed: PropertyImportResult['failed'] = [];
  const valid: ValidRow[] = [];
  const seen = new Map<string, number>();

  for (const record of records) {
    if (record.fields.length !== columns.length) {
      failed.push({ line: record.line, reason: `expected ${columns.length} fields, got ${record.fields.length}` });
      continue;
    }
    const value = (column: Column): string => {
      const index = columns.indexOf(column);
      return index === -1 ? '' : collapseWhitespace(record.fields[index]!);
    };

    const label = value('label');
    const unit = value('unit') || null;
    const address = value('address');
    const aliases = [
      ...new Set(
        value('aliases')
          .split(';')
          .map((alias) => collapseWhitespace(alias))
          .filter((alias) => alias !== ''),
      ),
    ];

    const reason =
      label === '' ? 'label is empty'
      : label.length > MAX.label ? `label is longer than ${MAX.label} characters`
      : unit !== null && unit.length > MAX.unit ? `unit is longer than ${MAX.unit} characters`
      : address === '' ? 'address is empty'
      : address.length > MAX.address ? `address is longer than ${MAX.address} characters`
      : normalizeAddress(address) === '' ? 'address has no letters or digits'
      : aliases.some((alias) => alias.length > MAX.alias) ? `an alias is longer than ${MAX.alias} characters`
      : null;
    if (reason) {
      failed.push({ line: record.line, reason });
      continue;
    }

    // Case-insensitive within the file: "Harbour View" and "harbour view" in
    // one import are almost certainly the same building typed twice.
    const key = `${label.toLowerCase()}\u0000${(unit ?? '').toLowerCase()}`;
    const firstLine = seen.get(key);
    if (firstLine !== undefined) {
      failed.push({ line: record.line, reason: `duplicate of line ${firstLine} (same label and unit)` });
      continue;
    }
    seen.set(key, record.line);
    valid.push({ line: record.line, label, unit, address, normalizedAddress: normalizeAddress(address), aliases });
  }

  const run = async (tx: Db): Promise<PropertyImportResult> => {
    let inserted = 0;
    let updated = 0;
    for (const row of valid) {
      const result = await tx.query<{ inserted: boolean }>(
        `INSERT INTO s1_properties (id, tenant_id, source, label, unit_reference, address_line1, normalized_address, aliases)
         VALUES ($1, $2, 'csv', $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, label, (COALESCE(unit_reference, '')))
         DO UPDATE SET address_line1 = EXCLUDED.address_line1,
                       normalized_address = EXCLUDED.normalized_address,
                       aliases = EXCLUDED.aliases,
                       is_active = true,
                       updated_at = now()
          WHERE s1_properties.address_line1 IS DISTINCT FROM EXCLUDED.address_line1
             OR s1_properties.normalized_address IS DISTINCT FROM EXCLUDED.normalized_address
             OR s1_properties.aliases IS DISTINCT FROM EXCLUDED.aliases
             OR s1_properties.is_active = false
         RETURNING (xmax = 0) AS inserted`,
        [newId('s1prp'), input.tenantId, row.label, row.unit, row.address, row.normalizedAddress, row.aliases],
      );
      if (result.length === 0) continue;
      if (result[0]!.inserted) inserted += 1;
      else updated += 1;
    }

    const summary: PropertyImportResult = {
      applied: input.apply,
      rows: records.length,
      inserted,
      updated,
      unchanged: valid.length - inserted - updated,
      failed,
    };

    if (input.apply) {
      await writeAudit(tx, {
        tenantId: input.tenantId,
        actorType: 'human',
        actorId: input.actor,
        action: 's1.properties.imported',
        objectType: 's1_properties',
        after: { rows: summary.rows, inserted, updated, unchanged: summary.unchanged, failed: failed.length },
      });
      return summary;
    }
    // A dry run does the same writes so the counts are real, then rolls back.
    throw new DryRun(summary);
  };

  try {
    return await db.tx(run);
  } catch (error) {
    if (error instanceof DryRun) return error.result;
    throw error;
  }
}

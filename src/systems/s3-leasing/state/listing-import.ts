/**
 * `npm run listings`: the vacancy list from a CSV, checked against S1's
 * property master through s1_property_lookup_v1 (design §12, AC-13).
 *
 * An applied import means: this file IS the complete list of units available
 * now. Valid rows are listed (inserted or updated by listing_code), listed
 * units missing from the file become unlisted. Bad rows are reported by line
 * and column; the other rows still load. Two guards stop a wrong file from
 * emptying the list silently: no valid row at all, or more than half of the
 * listed units would be unlisted (unless --allow-mass-unlist).
 *
 * Listings change only here, recorded in s3_listing_imports and audit_log
 * (rules §1.5); never through SQL by hand or /ui.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../../../platform/state/db.ts';
import { writeAudit } from '../../../platform/tenancy/tenant-context.ts';
import { parseCsv } from '../../../shared/csv.ts';
import { newId } from '../../../shared/ids.ts';
import { loadS3Config } from '../domain/config.ts';
import { readProperties, type PropertyRow } from './property-lookup.ts';

export const LISTING_COLUMNS = ['listing_code', 'property_label', 'unit_reference', 'rent', 'currency', 'available_from'] as const;

export type ImportError = { line: number; column: string | null; message: string };

export type ValidListingRow = {
  line: number;
  listingCode: string;
  property: PropertyRow;
  rentMinor: number;
  currency: string;
  availableFrom: string;
};

export type ListingImportResult = {
  applied: boolean;
  refused: string | null;
  importId: string | null;
  rowsTotal: number;
  rowsValid: number;
  rowsRejected: number;
  errors: ImportError[];
  listed: string[];
  unlisted: string[];
  unchanged: string[];
};

const RENT = /^\d{1,7}\.\d{2}$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Checks every row; never touches the database except to read the property view. */
export function validateListingRows(
  csv: string,
  input: { properties: PropertyRow[]; currency: string; listingCodePattern: string },
): { rowsTotal: number; valid: ValidListingRow[]; errors: ImportError[] } {
  const records = parseCsv(csv);
  const header = records.shift();
  if (!header) throw new Error('the file is empty');
  const columns = header.fields.map((name) => name.trim().toLowerCase());
  const unknown = columns.filter((name) => !(LISTING_COLUMNS as readonly string[]).includes(name));
  if (unknown.length > 0) throw new Error(`unknown column(s): ${unknown.join(', ')}. Expected: ${LISTING_COLUMNS.join(', ')}`);
  const missing = LISTING_COLUMNS.filter((name) => !columns.includes(name));
  if (missing.length > 0) throw new Error(`missing column(s): ${missing.join(', ')}`);

  const codePattern = new RegExp(`^(?:${input.listingCodePattern})$`, 'i');
  const active = input.properties.filter((p) => p.is_active);
  const errors: ImportError[] = [];
  const valid: ValidListingRow[] = [];
  const seenCodes = new Map<string, number>();
  const seenUnits = new Map<string, number>();

  for (const record of records) {
    const cell = (name: (typeof LISTING_COLUMNS)[number]): string => (record.fields[columns.indexOf(name)] ?? '').trim();
    const rowErrors: ImportError[] = [];
    const fail = (column: string | null, message: string): void => {
      rowErrors.push({ line: record.line, column, message });
    };

    const code = cell('listing_code').toUpperCase();
    if (!code) fail('listing_code', 'empty');
    else if (!codePattern.test(code)) fail('listing_code', `"${code}" does not match the listing code pattern`);
    else if (seenCodes.has(code)) fail('listing_code', `"${code}" already appears on line ${seenCodes.get(code)}`);

    const label = cell('property_label');
    const unit = cell('unit_reference');
    let property: PropertyRow | undefined;
    if (!label || !unit) {
      fail(!label ? 'property_label' : 'unit_reference', 'empty');
    } else {
      const found = active.filter(
        (p) => p.label.trim().toLowerCase() === label.toLowerCase() && (p.unit_reference ?? '').trim().toLowerCase() === unit.toLowerCase(),
      );
      if (found.length === 0) fail('unit_reference', `"${label}" unit "${unit}" is not an active unit in the S1 property master`);
      else if (found.length > 1) fail('unit_reference', `"${label}" unit "${unit}" matches ${found.length} units in the S1 property master`);
      else {
        property = found[0]!;
        if (seenUnits.has(property.property_id)) fail('unit_reference', `this unit is already listed on line ${seenUnits.get(property.property_id)}`);
      }
    }

    const rent = cell('rent');
    let rentMinor = 0;
    if (!RENT.test(rent)) fail('rent', `"${rent}" must be digits, a dot and exactly two decimals, without thousands separators (2450.00)`);
    else {
      rentMinor = Number(rent.replace('.', ''));
      if (rentMinor <= 0) fail('rent', 'must be more than 0');
    }

    const currency = cell('currency').toUpperCase();
    if (currency !== input.currency) fail('currency', `"${currency}" is not the tenant's currency ${input.currency}`);

    const availableFrom = cell('available_from');
    if (!validIsoDate(availableFrom)) fail('available_from', `"${availableFrom}" must be a date written YYYY-MM-DD`);

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
      continue;
    }
    // Only a row that loads claims its code and its unit.
    seenCodes.set(code, record.line);
    seenUnits.set(property!.property_id, record.line);
    valid.push({ line: record.line, listingCode: code, property: property!, rentMinor, currency, availableFrom });
  }
  return { rowsTotal: records.length, valid, errors };
}

type ExistingListing = {
  id: string;
  listing_code: string;
  property_id: string;
  rent_minor: string;
  currency: string;
  available_from: string;
  status: string;
};

export async function importListings(
  db: Db,
  input: { tenantId: string; csv: string; filename?: string | null; apply: boolean; actor: string; allowMassUnlist?: boolean; now?: Date },
): Promise<ListingImportResult> {
  const config = await loadS3Config(db, input.tenantId);
  const properties = await readProperties(db, input.tenantId);
  const { rowsTotal, valid, errors } = validateListingRows(input.csv, {
    properties,
    currency: config.currency,
    listingCodePattern: config.listingCodePattern,
  });
  const existing = await db.query<ExistingListing>(
    `SELECT id, listing_code, property_id, rent_minor::text, currency, to_char(available_from, 'YYYY-MM-DD') AS available_from, status
       FROM s3_listings WHERE tenant_id = $1`,
    [input.tenantId],
  );
  const byCode = new Map(existing.map((row) => [row.listing_code, row]));
  const inFile = new Set(valid.map((row) => row.listingCode));
  const currentlyListed = existing.filter((row) => row.status === 'listed');

  const unlisted = currentlyListed.filter((row) => !inFile.has(row.listing_code)).map((row) => row.listing_code);
  const listed: string[] = [];
  const unchanged: string[] = [];
  for (const row of valid) {
    const before = byCode.get(row.listingCode);
    const same =
      before &&
      before.status === 'listed' &&
      before.property_id === row.property.property_id &&
      Number(before.rent_minor) === row.rentMinor &&
      before.currency === row.currency &&
      before.available_from === row.availableFrom;
    (same ? unchanged : listed).push(row.listingCode);
  }

  const result: ListingImportResult = {
    applied: false,
    refused: null,
    importId: null,
    rowsTotal,
    rowsValid: valid.length,
    rowsRejected: rowsTotal - valid.length,
    errors,
    listed,
    unlisted,
    unchanged,
  };

  if (valid.length === 0) {
    result.refused = 'no valid row: an empty or broken file must not unlist every unit';
    return result;
  }
  if (currentlyListed.length > 0 && unlisted.length * 2 > currentlyListed.length && !input.allowMassUnlist) {
    result.refused = `${unlisted.length} of ${currentlyListed.length} listed units would become unlisted (more than half); check the file, or re-run with --allow-mass-unlist`;
    return result;
  }
  if (!input.apply) return result;

  const now = input.now ?? new Date();
  const importId = newId('s3imp');
  const sha = createHash('sha256').update(input.csv).digest('hex');
  await db.tx(async (tx) => {
    await tx.query(
      `INSERT INTO s3_listing_imports (id, tenant_id, actor, filename, file_sha256, rows_total, rows_valid, rows_rejected, errors,
                                       listed_count, unlisted_count, unchanged_count, mass_unlist_override, applied_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [importId, input.tenantId, input.actor, input.filename ?? null, sha, rowsTotal, valid.length, rowsTotal - valid.length,
        JSON.stringify(errors), listed.length, unlisted.length, unchanged.length, Boolean(input.allowMassUnlist) && unlisted.length * 2 > currentlyListed.length, now],
    );
    // Unlist first: a unit whose code changes must not hold two listed rows for a moment.
    const moving = valid.filter((row) => {
      const before = byCode.get(row.listingCode);
      return before && before.property_id !== row.property.property_id;
    });
    const toUnlist = [...unlisted, ...moving.map((row) => row.listingCode)];
    if (toUnlist.length > 0) {
      await tx.query(
        `UPDATE s3_listings SET status = 'unlisted', unlisted_at = $3, last_import_id = $4, updated_at = now()
          WHERE tenant_id = $1 AND listing_code = ANY($2::text[]) AND status = 'listed'`,
        [input.tenantId, toUnlist, now, importId],
      );
    }
    // A unit listed under another code that is not in this file was unlisted above; one listed per unit holds.
    for (const row of valid) {
      const snapshot = {
        label: row.property.label,
        aliases: row.property.aliases,
        unit_reference: row.property.unit_reference,
        address_line1: row.property.address_line1,
        city: row.property.city,
      };
      if (unchanged.includes(row.listingCode)) {
        await tx.query(`UPDATE s3_listings SET last_import_id = $3 WHERE tenant_id = $1 AND listing_code = $2`, [input.tenantId, row.listingCode, importId]);
        continue;
      }
      await tx.query(
        `INSERT INTO s3_listings (id, tenant_id, listing_code, property_id, unit_reference, property_snapshot, rent_minor, currency,
                                  available_from, status, last_import_id, listed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'listed',$10,$11)
         ON CONFLICT (tenant_id, listing_code) DO UPDATE
            SET property_id = EXCLUDED.property_id, unit_reference = EXCLUDED.unit_reference,
                property_snapshot = EXCLUDED.property_snapshot, rent_minor = EXCLUDED.rent_minor,
                currency = EXCLUDED.currency, available_from = EXCLUDED.available_from, status = 'listed',
                unlisted_at = NULL, last_import_id = EXCLUDED.last_import_id,
                listed_at = CASE WHEN s3_listings.status = 'listed' THEN s3_listings.listed_at ELSE EXCLUDED.listed_at END,
                updated_at = now()`,
        [newId('s3lst'), input.tenantId, row.listingCode, row.property.property_id, row.property.unit_reference ?? '',
          JSON.stringify(snapshot), row.rentMinor, row.currency, row.availableFrom, importId, now],
      );
    }
    await writeAudit(tx, {
      tenantId: input.tenantId,
      actorType: 'human',
      actorId: input.actor,
      action: 'listings.imported',
      objectType: 's3_listing_imports',
      objectId: importId,
      after: { filename: input.filename ?? null, file_sha256: sha, listed, unlisted, unchanged, rows_rejected: rowsTotal - valid.length },
    });
  });
  return { ...result, applied: true, importId };
}

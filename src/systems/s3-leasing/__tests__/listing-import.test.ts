import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { importListings } from '../state/listing-import.ts';
import { LISTINGS_CSV, seedS3 } from './harness.ts';

const TENANT = 'tnt_s3import';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedS3(db, TENANT);
});
afterEach(async () => {
  await db.close();
});

const HEADER = 'listing_code,property_label,unit_reference,rent,currency,available_from';
const run = (csv: string, extra: Partial<Parameters<typeof importListings>[1]> = {}) =>
  importListings(db, { tenantId: TENANT, csv, filename: 'test.csv', apply: true, actor: 'tester', ...extra });

async function listings(): Promise<Record<string, unknown>[]> {
  return db.query(
    `SELECT listing_code, property_id, rent_minor::text, currency, available_from::text, status, unlisted_at IS NOT NULL AS unlisted
       FROM s3_listings WHERE tenant_id = $1 ORDER BY listing_code`,
    [TENANT],
  );
}

test('import: a dry run writes nothing; apply loads the file; the same file again changes no unit but is recorded (AC-13)', async () => {
  const dry = await run(LISTINGS_CSV, { apply: false });
  assert.deepEqual({ applied: dry.applied, listed: dry.listed, errors: dry.errors }, { applied: false, listed: ['HV-4B', 'HV-9A', 'RF-5'], errors: [] });
  assert.equal((await listings()).length, 0);

  const first = await run(LISTINGS_CSV);
  assert.equal(first.applied, true);
  const loaded = await listings();
  assert.deepEqual(loaded.map((l) => [l.listing_code, l.rent_minor, l.available_from, l.status]), [
    ['HV-4B', '245000', '2027-01-15', 'listed'],
    ['HV-9A', '260000', '2027-02-01', 'listed'],
    ['RF-5', '180000', '2027-01-05', 'listed'],
  ]);
  const again = await run(LISTINGS_CSV);
  assert.deepEqual({ listed: again.listed, unchanged: again.unchanged, unlisted: again.unlisted }, { listed: [], unchanged: ['HV-4B', 'HV-9A', 'RF-5'], unlisted: [] });
  assert.deepEqual(await listings(), loaded, 'no unit data changed');
  const imports = await db.query<{ unchanged_count: number }>('SELECT unchanged_count FROM s3_listing_imports WHERE tenant_id = $1 ORDER BY applied_at', [TENANT]);
  assert.deepEqual(imports.map((i) => i.unchanged_count), [0, 3], 'both imports are recorded; the second one refreshes listing_fresh');
  const audit = await db.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'listings.imported'`, [TENANT]);
  assert.equal(audit.length, 2);
});

test('import: every column rule reports its own line, and the valid rows still load', async () => {
  const csv = [
    HEADER,
    'HV-4B,Harbour View Apartments,4B,2450.00,USD,2027-01-15', // line 2 ok
    'hv-9a,harbour view apartments,9a,2600.00,usd,2027-02-01', // line 3 ok: case-insensitive, code upper-cased
    'HV-4B,Riverside Flats,1A,1750.00,USD,2027-01-10', // line 4 duplicate code
    'NOTACODE,Riverside Flats,1A,1750.00,USD,2027-01-10', // line 5 pattern
    'RF-7X,Riverside Towers,7,1750.00,USD,2027-01-10', // line 6 unknown property
    'RF-77,Riverside Flats,77,1750.00,USD,2027-01-10', // line 7 unknown unit
    'HV-4C,Harbour View Apartments,4B,2450.00,USD,2027-01-15', // line 8 unit already on line 2
    'RF-1A,Riverside Flats,1A,"1,750.00",USD,2027-01-10', // line 9 thousands separator
    'RF-5,Riverside Flats,5,1800,USD,2027-01-05', // line 10 no decimals
    'RF-7,Riverside Flats,7,0.00,USD,2027-01-05', // line 11 zero rent
    'HV-12A,Harbour View Apartments,12A,2700.00,EUR,2027-01-05', // line 12 currency
    'HV-12A,Harbour View Apartments,12A,2700.00,USD,15/01/2027', // line 13 date format
    'HV-12A,Harbour View Apartments,12A,2700.00,USD,2027-02-30', // line 14 impossible date
    '',
  ].join('\n');
  const result = await run(csv);
  assert.equal(result.applied, true);
  assert.deepEqual(result.listed, ['HV-4B', 'HV-9A']);
  assert.equal(result.rowsTotal, 13);
  assert.equal(result.rowsRejected, 11);
  const byLine = Object.fromEntries(result.errors.map((e) => [e.line, `${e.column}: ${e.message}`]));
  assert.match(byLine[4]!, /listing_code: "HV-4B" already appears on line 2/);
  assert.match(byLine[5]!, /listing_code: .*pattern/);
  assert.match(byLine[6]!, /not an active unit in the S1 property master/);
  assert.match(byLine[7]!, /not an active unit in the S1 property master/);
  assert.match(byLine[8]!, /already listed on line 2/);
  assert.match(byLine[9]!, /^rent: /);
  assert.match(byLine[10]!, /^rent: /);
  assert.match(byLine[11]!, /^rent: must be more than 0/);
  assert.match(byLine[12]!, /^currency: "EUR"/);
  assert.match(byLine[13]!, /^available_from: /);
  assert.match(byLine[14]!, /^available_from: /);
  const stored = await db.query<{ errors: unknown[] }>('SELECT errors FROM s3_listing_imports WHERE tenant_id = $1', [TENANT]);
  assert.equal(stored[0]!.errors.length, 11);
});

test('import: an inactive S1 unit and another tenant\'s unit are refused', async () => {
  await db.query(`UPDATE s1_properties SET is_active = false WHERE tenant_id = $1 AND unit_reference = '7'`, [TENANT]);
  await seedS3(db, 'tnt_s3import_b', {
    s1Address: 'm@b.example',
    s3Address: 'm+leasing@b.example',
    units: [{ label: 'Elsewhere Tower', unit: '1', aliases: [], address: '1 Other St', city: 'Perth' }],
  });
  const result = await run([HEADER, 'RF-5,Riverside Flats,5,1800.00,USD,2027-01-05', 'RF-7,Riverside Flats,7,1800.00,USD,2027-01-05', 'ET-1,Elsewhere Tower,1,900.00,USD,2027-01-05', ''].join('\n'));
  assert.deepEqual(result.listed, ['RF-5']);
  assert.deepEqual(result.errors.map((e) => e.line), [3, 4]);
});

test('import: a file without one valid row, or one that unlists more than half, is refused and writes nothing', async () => {
  const fixture = await readFile(path.join(process.cwd(), 'fixtures', 'listings-example.csv'), 'utf8');
  const loaded = await run(fixture);
  assert.deepEqual(loaded.listed, ['HV-4B', 'HV-9A', 'RF-1A', 'RF-5'], 'the example file loads against the dev units');

  const empty = await run(`${HEADER}\n`);
  assert.match(empty.refused!, /no valid row/);
  const broken = await run(`${HEADER}\nXX,Nowhere,1,abc,USD,2027-01-01\n`);
  assert.match(broken.refused!, /no valid row/);

  const one = await run(`${HEADER}\nHV-4B,Harbour View Apartments,4B,2450.00,USD,2027-01-15\n`);
  assert.match(one.refused!, /3 of 4 listed units would become unlisted/);
  assert.equal((await listings()).filter((l) => l.status === 'listed').length, 4, 'nothing was unlisted');
  assert.equal((await db.query('SELECT 1 FROM s3_listing_imports WHERE tenant_id = $1', [TENANT])).length, 1, 'refused imports are not recorded as applied');

  const forced = await run(`${HEADER}\nHV-4B,Harbour View Apartments,4B,2450.00,USD,2027-01-15\n`, { allowMassUnlist: true });
  assert.deepEqual(forced.unlisted, ['HV-9A', 'RF-1A', 'RF-5']);
  const override = await db.query<{ mass_unlist_override: boolean }>('SELECT mass_unlist_override FROM s3_listing_imports WHERE id = $1', [forced.importId]);
  assert.equal(override[0]!.mass_unlist_override, true);

  // A unit that comes back is listed again; one that moves to another code keeps one listed row per unit.
  const back = await run(fixture.replace('RF-5,', 'RF-05,'), { allowMassUnlist: true });
  assert.deepEqual(back.listed.sort(), ['HV-9A', 'RF-05', 'RF-1A']);
  const rows = await listings();
  assert.deepEqual(rows.filter((r) => r.status === 'listed').map((r) => r.listing_code), ['HV-4B', 'HV-9A', 'RF-05', 'RF-1A']);
  assert.equal(rows.find((r) => r.listing_code === 'RF-5')!.status, 'unlisted');
});

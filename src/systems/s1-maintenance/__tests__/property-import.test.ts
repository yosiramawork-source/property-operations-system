import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { importProperties } from '../state/property-import.ts';

const TENANT = 'tnt_import';
const OTHER = 'tnt_import_other';
let db: Db;

afterEach(async () => {
  await db.close();
});

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedTenant(db, { id: OTHER, inboundAddresses: ['maintenance@other.example.com'] });
});

/** 50 data rows: 45 good, 5 broken in different ways. */
function fiftyRows(): string {
  const lines = ['label,unit,address,aliases'];
  for (let i = 1; i <= 45; i += 1) {
    const building = i <= 25 ? 'Harbour View Apartments' : 'Riverside Flats';
    const address = i <= 25 ? '"12 Harbour Street, Sydney"' : '"99 River Road, Sydney"';
    lines.push(`${building},${i}A,${address},${i <= 25 ? 'HVA;Harbour View' : ''}`);
  }
  lines.push(',1Z,"1 Nowhere Road",'); // line 47: no label
  lines.push('Harbour View Apartments,2Z,,'); // line 48: no address
  lines.push('Harbour View Apartments,3Z'); // line 49: too few fields
  lines.push('harbour view apartments,1a,"12 Harbour Street, Sydney",'); // line 50: duplicate of line 2
  lines.push(`Riverside Flats,${'X'.repeat(51)},"99 River Road, Sydney",`); // line 51: unit too long
  return `${lines.join('\n')}\n`;
}

async function propertyCount(tenantId: string): Promise<number> {
  const rows = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM s1_properties WHERE tenant_id = $1', [tenantId]);
  return Number(rows[0]!.count);
}

test('import: 50 rows with 5 broken -> 45 imported, 5 reported by line, the rest unaffected', async () => {
  const result = await importProperties(db, { tenantId: TENANT, csv: fiftyRows(), apply: true, actor: 'ops@example.com' });

  assert.equal(result.rows, 50);
  assert.equal(result.inserted, 45);
  assert.equal(result.updated, 0);
  assert.deepEqual(
    result.failed.map((failure) => failure.line),
    [47, 48, 49, 50, 51],
  );
  assert.match(result.failed[0]!.reason, /label is empty/);
  assert.match(result.failed[1]!.reason, /address is empty/);
  assert.match(result.failed[2]!.reason, /expected 4 fields, got 2/);
  assert.match(result.failed[3]!.reason, /duplicate of line 2/);
  assert.match(result.failed[4]!.reason, /unit is longer than 50/);
  assert.equal(await propertyCount(TENANT), 45);

  const row = await db.query<{ source: string; normalized_address: string; aliases: string[] }>(
    `SELECT source, normalized_address, aliases FROM s1_properties WHERE tenant_id = $1 AND unit_reference = '1A'`,
    [TENANT],
  );
  assert.equal(row[0]!.source, 'csv');
  assert.equal(row[0]!.normalized_address, '12 harbour street sydney');
  assert.deepEqual(row[0]!.aliases, ['HVA', 'Harbour View']);
});

test('import: importing the same file again creates nothing and changes nothing', async () => {
  await importProperties(db, { tenantId: TENANT, csv: fiftyRows(), apply: true, actor: 'ops@example.com' });
  const again = await importProperties(db, { tenantId: TENANT, csv: fiftyRows(), apply: true, actor: 'ops@example.com' });

  assert.equal(again.inserted, 0);
  assert.equal(again.updated, 0);
  assert.equal(again.unchanged, 45);
  assert.equal(await propertyCount(TENANT), 45);
});

test('import: a corrected address updates the existing row instead of adding one', async () => {
  const csv = 'label,unit,address\nHarbour View Apartments,4B,"12 Harbour Street, Sydney"\n';
  await importProperties(db, { tenantId: TENANT, csv, apply: true, actor: 'ops@example.com' });
  const fixed = await importProperties(db, {
    tenantId: TENANT,
    csv: 'label,unit,address\nHarbour View Apartments,4B,"14 Harbour St, Sydney"\n',
    apply: true,
    actor: 'ops@example.com',
  });

  assert.deepEqual([fixed.inserted, fixed.updated, fixed.unchanged], [0, 1, 0]);
  const rows = await db.query<{ normalized_address: string }>(
    'SELECT normalized_address FROM s1_properties WHERE tenant_id = $1',
    [TENANT],
  );
  assert.deepEqual(rows, [{ normalized_address: '14 harbour street sydney' }]);
});

test('import: a dry run reports real counts and writes nothing, not even an audit row', async () => {
  const result = await importProperties(db, { tenantId: TENANT, csv: fiftyRows(), apply: false, actor: 'dry-run' });

  assert.equal(result.applied, false);
  assert.equal(result.inserted, 45);
  assert.equal(result.failed.length, 5);
  assert.equal(await propertyCount(TENANT), 0);
  const audit = await db.query(`SELECT id FROM audit_log WHERE action = 's1.properties.imported'`);
  assert.equal(audit.length, 0);
});

test('import: an applied import is audited with who ran it and the counts', async () => {
  await importProperties(db, { tenantId: TENANT, csv: fiftyRows(), apply: true, actor: 'ops@example.com' });
  const audit = await db.query<{ tenant_id: string; actor_id: string; after: Record<string, number> }>(
    `SELECT tenant_id, actor_id, after FROM audit_log WHERE action = 's1.properties.imported'`,
  );
  assert.equal(audit.length, 1);
  assert.equal(audit[0]!.tenant_id, TENANT);
  assert.equal(audit[0]!.actor_id, 'ops@example.com');
  assert.deepEqual(audit[0]!.after, { rows: 50, inserted: 45, updated: 0, unchanged: 0, failed: 5 });
});

test('import: one tenant import never touches another tenant with the same buildings', async () => {
  const csv = 'label,unit,address\nHarbour View Apartments,4B,"12 Harbour Street, Sydney"\n';
  await importProperties(db, { tenantId: OTHER, csv, apply: true, actor: 'ops@example.com' });
  const mine = await importProperties(db, { tenantId: TENANT, csv, apply: true, actor: 'ops@example.com' });

  assert.equal(mine.inserted, 1, 'same label and unit in another tenant is not a conflict');
  assert.equal(await propertyCount(TENANT), 1);
  assert.equal(await propertyCount(OTHER), 1);
});

test('import: a wrong header or an unknown tenant rejects the whole file before writing', async () => {
  await assert.rejects(
    importProperties(db, { tenantId: TENANT, csv: 'name,unit,address\nX,1,Y\n', apply: true, actor: 'ops@example.com' }),
    /unknown column\(s\): name/,
  );
  await assert.rejects(
    importProperties(db, { tenantId: TENANT, csv: 'label,unit\nX,1\n', apply: true, actor: 'ops@example.com' }),
    /missing required column: address/,
  );
  await assert.rejects(
    importProperties(db, { tenantId: 'tnt_missing', csv: 'label,address\nX,Y\n', apply: true, actor: 'ops@example.com' }),
    /tenant tnt_missing does not exist/,
  );
  assert.equal(await propertyCount(TENANT), 0);
});

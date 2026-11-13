import assert from 'node:assert/strict';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { eraseTenant } from '../erasure.ts';
import { resetDb, seedTenant, testDb } from './test-db.ts';
import type { Db } from '../db.ts';

const TENANT = 'tnt_erase';
const ATTACHMENT_DIR = path.join(process.cwd(), 'tmp', 'erasure-test');
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT });
  await db.query(
    `INSERT INTO s1_properties (id, tenant_id, source, label, normalized_address)
     VALUES ('s1prp_erase', $1, 'manual', 'Erase Court', 'erase court')`,
    [TENANT],
  );
  await db.query(
    `INSERT INTO s1_requests (id, tenant_id, reference_code, issue_category, urgency, urgency_source,
                              description_raw, status)
     VALUES ('s1req_erase', $1, 'MR-2026-8001', 'plumbing', 'routine', 'model', 'x', 'new')`,
    [TENANT],
  );
  // Every real tenant has audit rows; erasure has to get past the append-only trigger.
  await db.query(
    `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action)
     VALUES ('aud_erase', $1, 'system', 'worker', 'run.transitioned')`,
    [TENANT],
  );
  await mkdir(path.join(ATTACHMENT_DIR, TENANT), { recursive: true });
  await writeFile(path.join(ATTACHMENT_DIR, TENANT, 'a.bin'), 'x');
});

afterEach(async () => {
  await db.close();
});

test('erasure: refuses to run without an exact confirmation', async () => {
  await assert.rejects(
    () => eraseTenant(db, { tenantId: TENANT, actor: 'me', attachmentDir: ATTACHMENT_DIR, confirm: 'wrong', apply: true }),
    /confirm/,
  );
  const tenants = await db.query('SELECT id FROM tenants');
  assert.equal(tenants.length, 1);
});

test('erasure: dry run counts rows and deletes nothing', async () => {
  const result = await eraseTenant(db, {
    tenantId: TENANT,
    actor: 'me@example.com',
    attachmentDir: ATTACHMENT_DIR,
    confirm: TENANT,
    apply: false,
  });
  assert.equal(result.applied, false);
  assert.equal(result.counts.s1_requests, 1);
  const tenants = await db.query('SELECT id FROM tenants');
  assert.equal(tenants.length, 1);
});

test('erasure: applying removes the tenant, its rows, its files, and leaves a record', async () => {
  const result = await eraseTenant(db, {
    tenantId: TENANT,
    actor: 'me@example.com',
    attachmentDir: ATTACHMENT_DIR,
    confirm: TENANT,
    apply: true,
  });
  assert.equal(result.applied, true);

  for (const table of ['tenants', 's1_requests', 's1_properties', 'events', 'workflow_runs', 's1_attachments', 'audit_log']) {
    const rows = await db.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table}`);
    assert.equal(Number(rows[0]!.count), 0, `${table} should be empty`);
  }

  const log = await db.query<{ tenant_id: string; actor: string; counts: Record<string, number> }>(
    'SELECT tenant_id, actor, counts FROM erasure_log',
  );
  assert.equal(log.length, 1);
  assert.equal(log[0]!.tenant_id, TENANT);
  assert.equal(log[0]!.actor, 'me@example.com');
  assert.equal(log[0]!.counts.s1_requests, 1);

  await assert.rejects(() => stat(path.join(ATTACHMENT_DIR, TENANT)));
});

test('erasure: audit_log stays append-only outside an erasure', async () => {
  await assert.rejects(() => db.query(`DELETE FROM audit_log WHERE id = 'aud_erase'`), /append-only/);
  await assert.rejects(
    () => db.query(`UPDATE audit_log SET action = 'x' WHERE id = 'aud_erase'`),
    /append-only/,
  );
  // Naming a different tenant does not open the door for this one.
  await assert.rejects(
    () =>
      db.tx(async (client) => {
        await client.query(`SELECT set_config('app.erasing_tenant', 'tnt_someone_else', true)`);
        await client.query(`DELETE FROM audit_log WHERE id = 'aud_erase'`);
      }),
    /append-only/,
  );
});

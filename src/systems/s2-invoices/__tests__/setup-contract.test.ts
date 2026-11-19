import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { CONTRACT_COLUMNS, checkS2Alerts, missingContractColumns } from '../alerts.ts';
import { loadS2Config } from '../domain/config.ts';
import { enableS2, plusAddress } from '../state/tenant-setup.ts';
import { importVendors } from '../state/vendor-import.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { eraseTenant } from '../../../platform/state/erasure.ts';
import { addWorkOrder, invoiceEmail, invoiceJson, s2Harness, s2TestConfig, seedS2, S1_ADDRESS, S2_ADDRESS, VENDOR_CSV } from './harness.ts';

const TENANT = 'tnt_s2setup';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});

afterEach(async () => {
  await db.close();
});

test('setup: S2 gets its own address and the starting values; an S1 address is refused', async () => {
  await seedTenant(db, { id: TENANT, inboundAddresses: [S1_ADDRESS] });
  await assert.rejects(enableS2(db, { tenantId: TENANT, inboundAddresses: [S1_ADDRESS], actor: 't' }), /already in use/);
  assert.equal(await enableS2(db, { tenantId: TENANT, inboundAddresses: [S2_ADDRESS], actor: 't' }), 'created');
  assert.equal(await enableS2(db, { tenantId: TENANT, inboundAddresses: [S2_ADDRESS], actor: 't' }), 'exists');
  const config = await loadS2Config(db, TENANT);
  assert.deepEqual(config.inboundAddresses, [S2_ADDRESS]);
  assert.equal(config.currency, 'USD');
  assert.equal(config.autoMatchLimitMinor, 100_000);
  assert.equal(config.reviewExpiryHours, 168);
  assert.equal(plusAddress('Operator.Test+old@Gmail.com'), 'operator.test+invoices@gmail.com');
});

test('vendors: a dry run writes nothing; one name or address points to one vendor; re-import changes nothing', async () => {
  await seedTenant(db, { id: TENANT, inboundAddresses: [S1_ADDRESS] });
  const dry = await importVendors(db, { tenantId: TENANT, csv: VENDOR_CSV, apply: false, actor: 't' });
  assert.equal(dry.inserted, 2);
  assert.equal((await db.query('SELECT id FROM s2_vendors')).length, 0);

  const applied = await importVendors(db, { tenantId: TENANT, csv: VENDOR_CSV, apply: true, actor: 't' });
  assert.deepEqual({ inserted: applied.inserted, failed: applied.failed }, { inserted: 2, failed: [] });
  const again = await importVendors(db, { tenantId: TENANT, csv: VENDOR_CSV, apply: true, actor: 't' });
  assert.deepEqual({ inserted: again.inserted, unchanged: again.unchanged }, { inserted: 0, unchanged: 2 });

  const clash = await importVendors(db, {
    tenantId: TENANT,
    csv: 'name,aliases,emails\nOther Co,Budi Plumbing,\nThird Co,,billing@budiplumbing.example\nFourth,,not-an-email\n',
    apply: true,
    actor: 't',
  });
  assert.equal(clash.inserted, 1, 'only the vendor whose address clashes is written, without the address');
  assert.equal(clash.failed.length, 3);
  const audit = await db.query<{ action: string }>(`SELECT action FROM audit_log WHERE tenant_id = $1 AND action = 's2.vendors_imported'`, [TENANT]);
  assert.equal(audit.length, 3);
});

test('contract: s1_work_order_lookup_v1 has every column S2 reads, with the expected types', async () => {
  assert.deepEqual(await missingContractColumns(db), []);
  const types = await db.query<{ column_name: string; data_type: string }>(
    `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 's1_work_order_lookup_v1'`,
  );
  const byName = Object.fromEntries(types.map((t) => [t.column_name, t.data_type]));
  assert.deepEqual(Object.keys(byName).sort(), [...CONTRACT_COLUMNS].sort());
  assert.equal(byName.request_opened_at, 'timestamp with time zone');
  assert.equal(byName.work_order_completed_at, 'timestamp with time zone');
  assert.equal(byName.reference_code, 'text');
});

test('contract: a request without a work order is not in the view, and tenants never see each other\'s', async () => {
  await seedS2(db, TENANT);
  await seedS2(db, 'tnt_s2b', { s1Address: 'm@b.example', s2Address: 'm+invoices@b.example' });
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  await addWorkOrder(db, 'tnt_s2b', { reference: 'MR-2026-0001' });
  await db.query(
    `INSERT INTO s1_requests (id, tenant_id, channel, reference_code, issue_category, urgency, urgency_source, description_raw, status)
     VALUES ('s1req_nowo', $1, 'manual', 'MR-2026-0099', 'other', 'routine', 'none', 'x', 'new')`,
    [TENANT],
  );
  const rows = await db.query<{ reference_code: string }>('SELECT reference_code FROM s1_work_order_lookup_v1 WHERE tenant_id = $1', [TENANT]);
  assert.deepEqual(rows.map((r) => r.reference_code), ['MR-2026-0001']);
});

test('erasure: deleting a tenant removes its invoices, vendors and matches, and counts them first', async () => {
  await seedS2(db, TENANT);
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = s2Harness(db, s2TestConfig(TENANT), new FakeLlmProvider([invoiceJson()]));
  await h.send(invoiceEmail());
  await h.drain();
  const result = await eraseTenant(db, { tenantId: TENANT, actor: 'ops', attachmentDir: h.config.mail.attachmentDir, confirm: TENANT, apply: true });
  assert.equal(result.counts.s2_invoices, 1);
  assert.equal(result.counts.s2_invoice_matches, 1);
  assert.equal(result.counts.s2_vendors, 2);
  for (const table of ['s2_invoices', 's2_invoice_matches', 's2_vendors', 's2_invoice_documents', 's2_invoice_checks']) {
    const rows = await db.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [TENANT]);
    assert.equal(rows.length, 0, table);
  }
});

test('alerts: an empty vendor master and a review queue older than its limit are reported', async () => {
  await seedTenant(db, { id: TENANT, inboundAddresses: [S1_ADDRESS] });
  await enableS2(db, { tenantId: TENANT, inboundAddresses: [S2_ADDRESS], actor: 't' });
  const empty = await checkS2Alerts(db, new Date());
  assert.deepEqual(empty.map((a) => a.code), ['s2_vendor_master_empty']);

  await importVendors(db, { tenantId: TENANT, csv: VENDOR_CSV, apply: true, actor: 't' });
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, status) VALUES ('run_old', $1, 's2-invoices', 'NEEDS_HUMAN')`, [TENANT]);
  await db.query(
    `INSERT INTO hitl_tasks (id, tenant_id, run_id, step_name, reason, summary, proposed, expires_at, created_at)
     VALUES ('hitl_old', $1, 'run_old', 'resolve_decision', 'rule_conflict', 'old', '{}', now() + interval '5 days', now() - interval '50 hours')`,
    [TENANT],
  );
  const backlog = await checkS2Alerts(db, new Date());
  assert.deepEqual(backlog.map((a) => a.code), ['s2_review_backlog']);
});

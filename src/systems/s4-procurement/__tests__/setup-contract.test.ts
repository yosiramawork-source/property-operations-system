import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { eraseTenant } from '../../../platform/state/erasure.ts';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import { enableS2 } from '../../s2-invoices/state/tenant-setup.ts';
import { loadS4Config, parseS4Config, s4ConfigProblems } from '../domain/config.ts';
import { CONTRACTS, contractProblems, readOpenWorkOrders, readProperty, readVendors, readWorkOrder } from '../state/contracts.ts';
import { enableS4 } from '../state/tenant-setup.ts';
import { OFFICE, S2_ADDRESS, S4_ADDRESS, addOpenWorkOrder, seedS4 } from './harness.ts';

const TENANT = 'tnt_s4setup';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});
afterEach(async () => {
  await db.close();
});

const S4_TABLES = [
  's4_reference_counters', 's4_rfqs', 's4_rfq_vendors', 's4_messages', 's4_message_documents', 's4_extractions',
  's4_message_checks', 's4_quotes', 's4_purchase_orders', 's4_notifications', 's4_events',
];

test('migration: every S4 table exists with a tenant_id that cascades from tenants, and none points into s1_* or s2_*', async () => {
  const rows = await db.query<{ table_name: string; is_nullable: string }>(
    `SELECT table_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id' AND table_name LIKE 's4\\_%'`,
  );
  assert.deepEqual(rows.map((r) => r.table_name).sort(), [...S4_TABLES].sort());
  assert.ok(rows.every((r) => r.is_nullable === 'NO'));
  const foreign = await db.query<{ child: string; parent: string; delete_rule: string }>(
    `SELECT tc.table_name AS child, ccu.table_name AS parent, rc.delete_rule
       FROM information_schema.table_constraints tc
       JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
       JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name LIKE 's4\\_%'`,
  );
  assert.ok(foreign.every((f) => !/^s[123]_/.test(f.parent)), 'no foreign key into another system (ADR-0011)');
  for (const table of S4_TABLES) {
    assert.ok(foreign.some((f) => f.child === table && f.parent === 'tenants' && f.delete_rule === 'CASCADE'), `${table} cascades from tenants`);
  }
});

test('contract: the three views have the columns and types S4 reads, show one tenant only, and a missing view is a broken contract', async () => {
  assert.deepEqual(await contractProblems(db), []);
  for (const [view, columns] of Object.entries(CONTRACTS)) {
    const actual = await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = $1`, [view]);
    for (const column of Object.keys(columns)) assert.ok(actual.some((c) => c.column_name === column), `${view}.${column}`);
  }
  const { propertyId } = await seedS4(db, TENANT);
  await seedS4(db, 'tnt_s4other', { s1Address: 'm@other.example', s2Address: 'm+invoices@other.example', s4Address: 'm+procurement@other.example' });
  const mine = await addOpenWorkOrder(db, TENANT, { propertyId });
  const theirs = await addOpenWorkOrder(db, 'tnt_s4other');

  const row = await readWorkOrder(db, TENANT, mine.workOrderId);
  assert.equal(row?.reference_code, mine.reference);
  assert.equal(row?.issue_category, 'plumbing');
  assert.equal(row?.urgency, 'routine');
  assert.match(row?.description_normalized ?? '', /Kitchen tap/);
  assert.equal(await readWorkOrder(db, TENANT, theirs.workOrderId), null, 'another tenant\'s work order is invisible');
  assert.deepEqual((await readOpenWorkOrders(db, TENANT)).map((w) => w.work_order_id), [mine.workOrderId]);
  assert.equal((await readProperty(db, TENANT, propertyId))?.city, 'Sydney');

  const vendors = await readVendors(db, TENANT);
  assert.equal(vendors.length, 4);
  assert.deepEqual(vendors.find((v) => v.name === 'Coolair HVAC')?.emails, ['office@coolair.example', 'quotes@coolair.example']);
  assert.deepEqual(vendors.find((v) => v.name === 'Budi Plumbing Services')?.normalized_aliases, ['budi plumbing', 'budi']);
  assert.equal((await readVendors(db, 'tnt_s4other')).length, 4, 'each tenant sees its own four');

  // A view that disappears is a broken contract, never "no work order".
  const marker = new Error('rollback');
  await assert.rejects(
    db.tx(async (tx) => {
      await tx.query('DROP VIEW s2_vendor_lookup_v1');
      assert.deepEqual(await contractProblems(tx), ['s2_vendor_lookup_v1 is missing']);
      await assert.rejects(readVendors(tx, TENANT), (error: unknown) => error instanceof PermanentError && /contract s2_vendor_lookup_v1 is broken/.test((error as Error).message));
      throw marker;
    }),
    (error: unknown) => error === marker,
  );
  assert.deepEqual(await contractProblems(db), [], 'the view is back after the rollback');
});

test('setup: s4:enable needs S1 and S2, refuses another system\'s address, changes nothing the second time, and records the From alias', async () => {
  await seedTenant(db, { id: TENANT });
  await assert.rejects(enableS4(db, { tenantId: TENANT, inboundAddresses: [S4_ADDRESS], officeContact: OFFICE, actor: 't' }), /s2-invoices is not active/);
  await enableS2(db, { tenantId: TENANT, inboundAddresses: [S2_ADDRESS], actor: 't' });
  await assert.rejects(enableS4(db, { tenantId: TENANT, inboundAddresses: [S2_ADDRESS], officeContact: OFFICE, actor: 't' }), /already in use/);
  await assert.rejects(
    enableS4(db, { tenantId: TENANT, inboundAddresses: [S4_ADDRESS], officeContact: OFFICE, fromAlias: 'someone@example.com', actor: 't' }),
    /from_address must be one of inbound_addresses/,
  );
  const first = await enableS4(db, { tenantId: TENANT, inboundAddresses: [S4_ADDRESS], officeContact: OFFICE, actor: 't' });
  assert.equal(first.result, 'created');
  const before = await db.query(`SELECT config, status FROM tenant_systems WHERE tenant_id = $1 AND system_key = 's4-procurement'`, [TENANT]);
  const again = await enableS4(db, { tenantId: TENANT, inboundAddresses: [S4_ADDRESS], officeContact: OFFICE, actor: 't' });
  assert.equal(again.result, 'exists');
  assert.deepEqual(await db.query(`SELECT config, status FROM tenant_systems WHERE tenant_id = $1 AND system_key = 's4-procurement'`, [TENANT]), before);

  const config = await loadS4Config(db, TENANT);
  assert.equal(config.fromAddress, null, 'From stays SMTP_FROM until the alias probe passed');
  assert.equal(config.approvalLimitMinor, 100000);
  assert.equal(config.defaultDeadlineHours, 72);
  assert.equal(config.reminderBeforeHours, 24);
  assert.ok(config.conditionalPriceTerms.includes('per hour'));
  assert.deepEqual(config.officeContact, OFFICE);

  assert.equal((await enableS4(db, { tenantId: TENANT, inboundAddresses: [S4_ADDRESS], officeContact: OFFICE, fromAlias: S4_ADDRESS, actor: 't' })).result, 'from_set');
  assert.equal((await loadS4Config(db, TENANT)).fromAddress, S4_ADDRESS);
  await assert.rejects(
    enableS4(db, { tenantId: TENANT, inboundAddresses: [S4_ADDRESS], officeContact: OFFICE, fromAlias: 'other@example.com', actor: 't' }),
    /from_address must be one of inbound_addresses/,
  );
  assert.equal((await enableS4(db, { tenantId: TENANT, inboundAddresses: [S4_ADDRESS], officeContact: OFFICE, fromAlias: null, actor: 't' })).result, 'from_cleared');
  const audit = await db.query<{ action: string }>(`SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 's4.%' ORDER BY created_at, id`, [TENANT]);
  assert.deepEqual(audit.map((a) => a.action), ['s4.enabled', 's4.config_changed', 's4.config_changed']);
});

test('config: a missing office contact or a From outside S4\'s addresses is invalid (alert s4_config_invalid), never a silent default', () => {
  const valid = { inbound_addresses: [S4_ADDRESS], office_contact: OFFICE };
  assert.deepEqual(s4ConfigProblems(valid), []);
  assert.ok(s4ConfigProblems({ inbound_addresses: [S4_ADDRESS] }).some((p) => p.startsWith('office_contact')));
  assert.ok(s4ConfigProblems({ office_contact: OFFICE }).some((p) => p.startsWith('inbound_addresses')));
  assert.ok(s4ConfigProblems({ ...valid, from_address: 'x@example.com' }).some((p) => p.startsWith('from_address')));
  assert.ok(s4ConfigProblems({ ...valid, reminder_before_hours: 72 }).some((p) => p.startsWith('reminder_before_hours')));
  assert.ok(s4ConfigProblems({ ...valid, review_alert_hours: 80 }).some((p) => p.startsWith('review_alert_hours')));
  assert.ok(s4ConfigProblems({ ...valid, default_deadline_hours: 12 }).some((p) => p.startsWith('default_deadline_hours')));
  assert.throws(() => parseS4Config({ ...valid, currency: 'XYZ' }), /invalid s4-procurement config/);
});

/** Rows written straight to S4's tables, to show what the database refuses on its own. */
async function insert(table: string, row: Record<string, unknown>): Promise<string> {
  const columns = Object.keys(row);
  await db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
  return row.id as string;
}

const rfq = (tenantId: string, workOrderId: string, values: Record<string, unknown> = {}) =>
  insert('s4_rfqs', {
    id: newId('s4rfq'), tenant_id: tenantId, reference_code: `RFQ-2026-${newId('x').slice(-6)}`, work_order_id: workOrderId,
    request_id: 's1req_x', request_reference: 'MR-2026-0001', work_order_snapshot: '{}', scope_text: 'Replace the kitchen tap cartridge.',
    status: 'open', deadline_at: new Date(), opened_at: new Date(), opened_by: 'Sari (tok_1)', created_by: 'Sari (tok_1)', ...values,
  });

const invitation = (tenantId: string, rfqId: string, suffix: string, values: Record<string, unknown> = {}) =>
  insert('s4_rfq_vendors', {
    id: newId('s4inv'), tenant_id: tenantId, rfq_id: rfqId, vendor_id: `s2ven_${suffix}`, vendor_name: `Vendor ${suffix}`,
    vendor_email: `${suffix.toLowerCase()}@vendor.example`, suffix, code: `${rfqId}-${suffix}`, status: 'sent', sent_at: new Date(), ...values,
  });

async function message(tenantId: string, values: Record<string, unknown> = {}): Promise<string> {
  const runId = newId('run');
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, status) VALUES ($1,$2,'s4-procurement','RECEIVED')`, [runId, tenantId]);
  const id = newId('s4msg');
  return insert('s4_messages', { id, tenant_id: tenantId, run_id: runId, source_external_id: `${id}#procurement`, from_address: 'a@vendor.example', status: 'received', received_at: new Date(), ...values });
}

const quote = (tenantId: string, invitationId: string, messageId: string, values: Record<string, unknown> = {}) =>
  insert('s4_quotes', {
    id: newId('s4qte'), tenant_id: tenantId, rfq_vendor_id: invitationId, message_id: messageId, total_minor: 45000, currency: 'USD',
    total_as_written: '450.00', total_source: 'model', tax_status: 'included', status: 'active', ...values,
  });

const po = (tenantId: string, rfqId: string, invitationId: string, quoteId: string, workOrderId: string, values: Record<string, unknown> = {}) =>
  insert('s4_purchase_orders', {
    id: newId('s4po'), tenant_id: tenantId, reference_code: `PO-2026-${newId('x').slice(-6)}`, rfq_id: rfqId, rfq_vendor_id: invitationId,
    quote_id: quoteId, work_order_id: workOrderId, request_reference: 'MR-2026-0001', vendor_id: 's2ven_A', vendor_name: 'Vendor A',
    vendor_email: 'a@vendor.example', vendor_names_normalized: ['vendor a'], scope_text: 'Replace the kitchen tap cartridge.',
    amount_minor: 45000, currency: 'USD', tax_basis: 'included', approval_limit_minor: 100000, selection_facts: '{}',
    selected_by: 'Sari (tok_1)', selected_by_token: 'tok_1', selected_at: new Date(), status: 'pending_approval', ...values,
  });

test('constraints: the database refuses a second request, a second active PO, one person above the limit, and a nameless email', async () => {
  await seedS4(db, TENANT);
  const first = await rfq(TENANT, 's1wo_1');
  await assert.rejects(rfq(TENANT, 's1wo_1'), /s4_rfqs_one_per_work_order/, 'a second live request for one work order');
  await rfq(TENANT, 's1wo_2', { status: 'cancelled', cancelled_at: new Date(), cancel_reason: 'wrong scope', cancelled_by: 'Sari (tok_1)' });
  await rfq(TENANT, 's1wo_2'); // after a cancelled one, a new request is allowed
  await assert.rejects(rfq(TENANT, 's1wo_3', { status: 'cancelled', cancelled_at: new Date() }), /s4_rfqs_cancel_reason/);
  await assert.rejects(rfq(TENANT, 's1wo_4', { opened_at: null }), /s4_rfqs_opened/);
  await assert.rejects(rfq(TENANT, 's1wo_5', { scope_text: 'too short' }), /s4_rfqs_scope_text_check/);

  const a = await invitation(TENANT, first, 'A');
  await invitation(TENANT, first, 'B');
  await invitation(TENANT, first, 'C');
  await assert.rejects(invitation(TENANT, first, 'D'), /s4_rfq_vendors_suffix_check/, 'a fourth vendor');
  await assert.rejects(invitation(TENANT, first, 'A', { vendor_id: 's2ven_X', vendor_email: 'x@vendor.example', code: 'x' }), /s4_rfq_vendors_rfq_id_suffix_key/);

  const m1 = await message(TENANT);
  const q1 = await quote(TENANT, a, m1);
  await assert.rejects(quote(TENANT, a, await message(TENANT)), /s4_quotes_one_active/, 'two active quotes for one invitation');
  await assert.rejects(quote(TENANT, a, await message(TENANT), { status: 'superseded', is_conditional: true }), /s4_quotes_conditional_by_human/);
  await assert.rejects(quote(TENANT, a, await message(TENANT), { status: 'superseded', total_source: 'model', total_as_written: null }), /s4_quotes_model_written/);
  await assert.rejects(message(TENANT, { status: 'recorded', processed_at: new Date(), rfq_vendor_id: a }), /s4_messages_recorded_verified/);

  const p1 = await po(TENANT, first, a, q1, 's1wo_1');
  await assert.rejects(po(TENANT, first, a, q1, 's1wo_1'), /s4_pos_one_active/, 'a second active PO for one work order');
  await assert.rejects(
    po(TENANT, first, a, q1, 's1wo_9', { amount_minor: 150000, status: 'approved', approved_by: 'Sari (tok_1)', approved_by_token: 'tok_1', approved_by_role: 'admin', approved_at: new Date() }),
    /s4_purchase_orders_two_people/,
    'above the limit the selector cannot approve',
  );
  await assert.rejects(
    po(TENANT, first, a, q1, 's1wo_9', { amount_minor: 150000, status: 'approved', approved_by: 'Rudi (tok_2)', approved_by_token: 'tok_2', approved_by_role: 'coordinator', approved_at: new Date() }),
    /s4_purchase_orders_two_people/,
    'above the limit only an admin approves',
  );
  await po(TENANT, first, a, q1, 's1wo_9', { amount_minor: 150000, status: 'approved', approved_by: 'Rudi (tok_2)', approved_by_token: 'tok_2', approved_by_role: 'admin', approved_at: new Date() });
  await assert.rejects(po(TENANT, first, a, q1, 's1wo_10', { status: 'approved' }), /s4_purchase_orders_approved/);

  const notification = (values: Record<string, unknown>) =>
    insert('s4_notifications', { id: newId('s4ntf'), tenant_id: TENANT, owner_id: a, rfq_vendor_id: a, to_ref: 'a@vendor.example', status: 'queued', ...values });
  await assert.rejects(notification({ template_key: 'rfq_invite' }), /s4_notifications_requested_by/, 'an invitation nobody asked for');
  await notification({ template_key: 'rfq_reminder' }); // the reminder is the only automatic email
  await assert.rejects(notification({ template_key: 'po_issue', requested_by: 'Sari (tok_1)' }), /s4_notifications_po_template/);
  await assert.rejects(notification({ template_key: 'po_issue', purchase_order_id: p1, requested_by: 'Sari (tok_1)' }), /s4_notifications_owner/);
  await notification({ template_key: 'po_issue', owner_id: p1, purchase_order_id: p1, requested_by: 'Sari (tok_1)' });
});

test('erasure: deleting a tenant counts and removes its S4 rows, and leaves other tenants alone', async () => {
  await seedS4(db, TENANT);
  await seedS4(db, 'tnt_s4other', { s1Address: 'm@other.example', s2Address: 'm+invoices@other.example', s4Address: 'm+procurement@other.example' });
  const r = await rfq(TENANT, 's1wo_1');
  const a = await invitation(TENANT, r, 'A');
  const m = await message(TENANT, { rfq_vendor_id: a });
  const q = await quote(TENANT, a, m);
  const p = await po(TENANT, r, a, q, 's1wo_1');
  await db.query(`UPDATE s4_messages SET purchase_order_id = $2 WHERE id = $1`, [m, p]);
  await insert('s4_events', { id: newId('s4evt'), tenant_id: TENANT, rfq_id: r, event_type: 'rfq_created', actor_type: 'human', actor_id: 'Sari (tok_1)' });
  await rfq('tnt_s4other', 's1wo_1');

  const dry = await eraseTenant(db, { tenantId: TENANT, actor: 'ops', attachmentDir: 'tmp/none', confirm: TENANT, apply: false });
  for (const table of ['s4_rfqs', 's4_rfq_vendors', 's4_messages', 's4_quotes', 's4_purchase_orders', 's4_events']) assert.equal(dry.counts[table], 1, table);
  await eraseTenant(db, { tenantId: TENANT, actor: 'ops', attachmentDir: 'tmp/none', confirm: TENANT, apply: true });
  for (const table of S4_TABLES) {
    assert.equal((await db.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [TENANT])).length, 0, table);
  }
  assert.equal((await db.query(`SELECT 1 FROM s4_rfqs WHERE tenant_id = 'tnt_s4other'`)).length, 1);
});

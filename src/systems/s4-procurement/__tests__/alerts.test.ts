import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { FakeMailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { checkS4Alerts } from '../alerts.ts';
import { loadS4Config } from '../domain/config.ts';
import { answerPo, approvePo, cancelRfq, currentListVersion, markMismatchHandled, selectQuote, type Actor } from '../state/orders.ts';
import { BUDI, COOLAIR, SPARK, copyingModel, flow, openRfq, quoteText, vendorEmail } from './flow.ts';
import { changeWorkOrder } from './harness.ts';

/**
 * AC-10: each S4 alert fires just past its threshold and not just before.
 * The clock is the `now` passed to checkS4Alerts; the rows keep their real
 * timestamps, read back from the database.
 */

const TENANT = 'tnt_s4alert';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});

afterEach(async () => {
  await db.close();
});

const SARI: Actor = { tokenId: 'tok_sari', actorId: 'Sari (tok_sari)', role: 'coordinator' };
const ANA: Actor = { tokenId: 'tok_ana', actorId: 'Ana (tok_ana)', role: 'admin' };

const at = (base: Date, hours: number): Date => new Date(new Date(base).getTime() + hours * 3_600_000);
const codes = async (now: Date): Promise<string[]> => (await checkS4Alerts(db, now)).map((a) => a.code);
const when = async (sql: string, id: string): Promise<Date> => (await db.query<{ t: Date }>(sql, [id]))[0]!.t;

test('no S4 tenant, no S4 alert', async () => {
  assert.deepEqual(await checkS4Alerts(db, new Date()), []);
});

test('PO alerts: awaiting approval 24 h, not sent 30 min, unanswered 24 h, S1 not assigned 4 h, S1 names another vendor', async () => {
  const opened = await openRfq(db, TENANT);
  const h = flow(db, TENANT, copyingModel());
  await h.send(vendorEmail({ from: BUDI, inReplyTo: opened.invites[BUDI]!.messageId, text: quoteText('450.00') }));
  await h.send(vendorEmail({ from: SPARK, inReplyTo: opened.invites[SPARK]!.messageId, text: quoteText('520.00') }));
  await h.drain();
  const [quote] = await db.query<{ id: string }>(`SELECT q.id FROM s4_quotes q JOIN s4_rfq_vendors v ON v.id = q.rfq_vendor_id WHERE v.vendor_email = $1 AND v.rfq_id = $2`, [BUDI, opened.rfqId]);
  const chosen = await selectQuote(db, {
    tenantId: TENANT,
    rfqId: opened.rfqId,
    quoteId: quote!.id,
    amountMinor: 45_000,
    taxBasis: 'included',
    reason: null,
    listVersion: await currentListVersion(db, TENANT, opened.rfqId),
    actor: SARI,
    config: await loadS4Config(db, TENANT),
    timeZone: 'UTC',
  });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const poId = (chosen as { poId: string }).poId;

  const selectedAt = await when('SELECT selected_at AS t FROM s4_purchase_orders WHERE id = $1', poId);
  assert.ok(!(await codes(at(selectedAt, 23.9))).includes('s4_po_awaiting_approval'));
  assert.ok((await codes(at(selectedAt, 24.1))).includes('s4_po_awaiting_approval'));
  assert.ok(!(await codes(at(selectedAt, 100))).includes('s4_rfq_past_deadline'), 'a request with an active PO is not "past the deadline"');

  assert.equal((await approvePo(db, { tenantId: TENANT, poId, actor: ANA })).ok, true);
  const approvedAt = await when('SELECT approved_at AS t FROM s4_purchase_orders WHERE id = $1', poId);
  assert.ok(!(await codes(at(approvedAt, 29 / 60))).includes('s4_po_not_sent'));
  assert.ok((await codes(at(approvedAt, 31 / 60))).includes('s4_po_not_sent'), 'approved and still not sent after 30 minutes');

  await h.drain();
  const sentAt = await when('SELECT sent_at AS t FROM s4_purchase_orders WHERE id = $1', poId);
  assert.ok(!(await codes(at(sentAt, 1))).includes('s4_po_not_sent'));
  assert.ok(!(await codes(at(sentAt, 23.9))).includes('s4_po_unanswered'));
  assert.ok((await codes(at(sentAt, 24.1))).includes('s4_po_unanswered'));

  assert.equal((await answerPo(db, { tenantId: TENANT, poId, answer: 'accepted', note: 'Budi said yes by phone', actor: SARI })).ok, true);
  const answeredAt = await when('SELECT answered_at AS t FROM s4_purchase_orders WHERE id = $1', poId);
  assert.ok(!(await codes(at(answeredAt, 3.9))).includes('s4_assignment_mismatch'), 'S1 gets four hours to be updated');
  assert.ok((await codes(at(answeredAt, 4.1))).includes('s4_assignment_mismatch'));
  await changeWorkOrder(db, opened.workOrderId, { assignee: 'Budi Plumbing Services' });
  assert.ok(!(await codes(at(answeredAt, 5))).includes('s4_assignment_mismatch'), 'S1 names the PO vendor');
  await changeWorkOrder(db, opened.workOrderId, { assignee: 'Spark Electrical Pty Ltd' });
  assert.ok((await codes(at(answeredAt, 0.1))).includes('s4_assignment_mismatch'), 'another vendor in S1 alerts at once');
  assert.equal((await markMismatchHandled(db, { tenantId: TENANT, poId, note: 'Spark does the electrical part; agreed with Budi', actor: SARI })).ok, true);
  assert.ok(!(await codes(at(answeredAt, 5))).includes('s4_assignment_mismatch'), 'handled stays quiet');
});

test('request alerts: past the deadline, work order changed in S1, vendor unreachable, review backlog 8 h', async () => {
  const opened = await openRfq(db, TENANT);
  const deadline = await when('SELECT deadline_at AS t FROM s4_rfqs WHERE id = $1', opened.rfqId);
  assert.ok(!(await codes(at(deadline, -1 / 60))).includes('s4_rfq_past_deadline'));
  assert.ok((await codes(at(deadline, 1 / 60))).includes('s4_rfq_past_deadline'));

  // A reply without a total goes to a person.
  const h = flow(db, TENANT, copyingModel());
  await h.send(vendorEmail({ from: COOLAIR, inReplyTo: opened.invites[COOLAIR]!.messageId, text: 'We can come on Tuesday; the price follows after we see it.' }));
  await h.drain();
  const opened8 = await db.query<{ t: Date }>(`SELECT h.created_at AS t FROM hitl_tasks h JOIN workflow_runs r ON r.id = h.run_id WHERE r.system_key = 's4-procurement' AND h.decision IS NULL`);
  assert.equal(opened8.length, 1);
  assert.ok(!(await codes(at(opened8[0]!.t, 7.9))).includes('s4_review_backlog'));
  assert.ok((await codes(at(opened8[0]!.t, 8.1))).includes('s4_review_backlog'));

  const now = new Date();
  assert.ok(!(await codes(now)).includes('s4_work_order_changed'));
  await changeWorkOrder(db, opened.workOrderId, { assignee: 'Someone Else' });
  assert.ok((await codes(now)).includes('s4_work_order_changed'), 'assigned in S1 while quotes are still being asked');

  assert.ok(!(await codes(now)).includes('s4_vendor_unreachable'));
  await db.query(`UPDATE s4_rfq_vendors SET status = 'undeliverable' WHERE id = $1`, [opened.invites[SPARK]!.id]);
  const unreachable = (await checkS4Alerts(db, now)).find((a) => a.code === 's4_vendor_unreachable');
  assert.ok(unreachable);
  assert.match(unreachable.detail, new RegExp(opened.invites[SPARK]!.code));

  assert.equal((await cancelRfq(db, { tenantId: TENANT, rfqId: opened.rfqId, reason: 'assigned directly in S1', actor: SARI })).ok, true);
  const after = await codes(at(deadline, 1));
  for (const code of ['s4_rfq_past_deadline', 's4_work_order_changed', 's4_vendor_unreachable']) assert.ok(!after.includes(code), `${code} stops once the request is cancelled`);
});

test('critical: a broken S4 config, and a missing S1 or S2 view', async () => {
  await openRfq(db, TENANT);
  assert.deepEqual((await checkS4Alerts(db, new Date())).filter((a) => a.severity === 'critical'), []);

  await db.query(`UPDATE tenant_systems SET config = jsonb_set(config, '{approval_limit_minor}', '"lots"') WHERE tenant_id = $1 AND system_key = 's4-procurement'`, [TENANT]);
  const invalid = (await checkS4Alerts(db, new Date())).find((a) => a.code === 's4_config_invalid');
  assert.ok(invalid);
  assert.equal(invalid.severity, 'critical');
  await db.query(`UPDATE tenant_systems SET config = jsonb_set(config, '{approval_limit_minor}', '100000') WHERE tenant_id = $1 AND system_key = 's4-procurement'`, [TENANT]);

  await db.query('ALTER VIEW s2_vendor_lookup_v1 RENAME TO s2_vendor_lookup_v1_hidden');
  try {
    const broken = (await checkS4Alerts(db, new Date())).find((a) => a.code === 's4_contract_broken');
    assert.ok(broken);
    assert.equal(broken.severity, 'critical');
    assert.match(broken.detail, /s2_vendor_lookup_v1/);
  } finally {
    await db.query('ALTER VIEW s2_vendor_lookup_v1_hidden RENAME TO s2_vendor_lookup_v1');
  }
  assert.ok(!(await codes(new Date())).includes('s4_contract_broken'));
});

test('finding 11: a purchase order the mail server refused is in s4_vendor_unreachable at once, not only after 30 minutes', async () => {
  const opened = await openRfq(db, TENANT);
  const h = flow(db, TENANT, copyingModel());
  await h.send(vendorEmail({ from: BUDI, inReplyTo: opened.invites[BUDI]!.messageId, text: quoteText('450.00') }));
  await h.drain();
  const [quote] = await db.query<{ id: string }>(`SELECT id FROM s4_quotes WHERE status = 'active'`);
  const chosen = await selectQuote(db, {
    tenantId: TENANT, rfqId: opened.rfqId, quoteId: quote!.id, amountMinor: 45_000, taxBasis: 'included', reason: 'only one quote came in',
    listVersion: await currentListVersion(db, TENANT, opened.rfqId), actor: SARI, config: await loadS4Config(db, TENANT), timeZone: 'UTC',
  });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const { poId } = chosen as { poId: string };
  assert.equal((await approvePo(db, { tenantId: TENANT, poId, actor: ANA })).ok, true);
  assert.ok(!(await codes(new Date())).includes('s4_vendor_unreachable'));
  await h.drain(new FakeMailSender('undeliverable'));
  const alert = (await checkS4Alerts(db, new Date())).find((a) => a.code === 's4_vendor_unreachable');
  const [po] = await db.query<{ reference_code: string; status: string }>('SELECT reference_code, status FROM s4_purchase_orders WHERE id = $1', [poId]);
  assert.equal(po!.status, 'approved');
  assert.match(alert!.detail, new RegExp(`1 PO\\(s\\): ${po!.reference_code}`));
  assert.doesNotMatch(alert!.detail, /invitation/);
});

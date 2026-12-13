import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { decideTask } from '../../../platform/hitl/service.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { loadS4Config } from '../domain/config.ts';
import {
  answerPo,
  approvePo,
  cancelPo,
  cancelRfq,
  currentListVersion,
  loadPo,
  markMismatchHandled,
  notifyClosed,
  selectQuote,
  type Actor,
} from '../state/orders.ts';
import { BUDI, COOLAIR, SPARK, copyingModel, flow, openRfq, quoteText, vendorEmail, type Flow, type Opened } from './flow.ts';
import { changeWorkOrder } from './harness.ts';

const TENANT = 'tnt_s4order';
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
const ANA_SECOND_TOKEN: Actor = { tokenId: 'tok_ana2', actorId: 'Ana (tok_ana2)', role: 'admin' };
const RINA: Actor = { tokenId: 'tok_rina', actorId: 'Rina (tok_rina)', role: 'admin' };
const BOOTSTRAP: Actor = { tokenId: 'env', actorId: 'bootstrap', role: 'admin' };
const PAT: Actor = { tokenId: 'tok_pat', actorId: 'Pat (tok_pat)', role: 'property_manager' };

type Quoted = Opened & { h: Flow; quoteOf: Record<string, string> };

/** A sent request, then quotes from the vendors named, through the real pipeline. */
async function quoted(amounts: Partial<Record<string, string>> = { [BUDI]: '450.00', [SPARK]: '520.00' }): Promise<Quoted> {
  const opened = await openRfq(db, TENANT);
  const h = flow(db, TENANT, copyingModel());
  for (const [vendor, amount] of Object.entries(amounts)) {
    await h.send(vendorEmail({ from: vendor, inReplyTo: opened.invites[vendor]!.messageId, text: quoteText(amount!) }));
  }
  await h.drain();
  const rows = await db.query<{ id: string; vendor_email: string }>(
    `SELECT q.id, v.vendor_email FROM s4_quotes q JOIN s4_rfq_vendors v ON v.id = q.rfq_vendor_id WHERE v.rfq_id = $1 AND q.status = 'active'`,
    [opened.rfqId],
  );
  assert.equal(rows.length, Object.keys(amounts).length, 'every quote was recorded without a person');
  return { ...opened, h, quoteOf: Object.fromEntries(rows.map((r) => [r.vendor_email, r.id])) };
}

async function select(q: Quoted, vendor: string, actor: Actor, options: { amountMinor?: number; reason?: string } = {}) {
  return selectQuote(db, {
    tenantId: TENANT,
    rfqId: q.rfqId,
    quoteId: q.quoteOf[vendor]!,
    amountMinor: options.amountMinor ?? (vendor === BUDI ? 45_000 : 52_000),
    taxBasis: 'included',
    reason: options.reason ?? null,
    listVersion: await currentListVersion(db, TENANT, q.rfqId),
    actor,
    config: await loadS4Config(db, TENANT),
    timeZone: 'UTC',
  });
}

async function selected(q: Quoted, vendor: string, actor: Actor, options: { amountMinor?: number; reason?: string } = {}): Promise<string> {
  const result = await select(q, vendor, actor, options);
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as { poId: string }).poId;
}

const SUBJECT = { issue: /^\[PO-\d{4}-\d{4}\] Purchase order$/, cancel: /^\[PO-\d{4}-\d{4}\] Purchase order cancelled$/, closed: /^\[RFQ-\d{4}-\d{4}-[A-C]\] Request closed$/ };
const poEmails = (h: Flow, template: keyof typeof SUBJECT) => h.mail.sent.filter((m) => SUBJECT[template].test(m.subject));

async function issueRun(poId: string): Promise<{ id: string; status: string } | undefined> {
  const rows = await db.query<{ id: string; status: string }>(`SELECT r.id, r.status FROM events e JOIN workflow_runs r ON r.event_id = e.id WHERE e.tenant_id = $1 AND e.external_id = $2`, [TENANT, `${poId}#send`]);
  return rows[0];
}

test('two people choose different vendors at once and approve is pressed 5 times: one PO, one email (AC-1)', async () => {
  const q = await quoted();
  const [a, b] = await Promise.all([select(q, BUDI, SARI), select(q, SPARK, ANA, { reason: 'Spark can start sooner' })]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  const loser = [a, b].find((r) => !r.ok)!;
  assert.equal(!loser.ok && loser.code, 'po_exists');
  const poId = ([a, b].find((r) => r.ok) as { poId: string }).poId;
  const approvals = await Promise.all([1, 2, 3, 4, 5].map(() => approvePo(db, { tenantId: TENANT, poId, actor: SARI })));
  assert.ok(approvals.every((r) => r.ok));
  assert.equal(approvals.filter((r) => r.ok && !r.alreadyApproved).length, 1);
  await q.h.drain();
  assert.equal(poEmails(q.h, 'issue').length, 1);
  const runs = await db.query(`SELECT 1 FROM events WHERE tenant_id = $1 AND external_id LIKE 's4po%#send'`, [TENANT]);
  assert.equal(runs.length, 1);
  const pos = await db.query<{ status: string }>('SELECT status FROM s4_purchase_orders WHERE tenant_id = $1', [TENANT]);
  assert.deepEqual(pos.map((p) => p.status), ['sent']);
});

test('two workers for one PO send one email', async () => {
  const q = await quoted();
  const poId = await selected(q, BUDI, SARI);
  assert.equal((await approvePo(db, { tenantId: TENANT, poId, actor: SARI })).ok, true);
  await Promise.all([q.h.drain(), q.h.drain()]);
  assert.equal(poEmails(q.h, 'issue').length, 1);
});

test('the approval matrix holds in the action and in the database (AC-3)', async () => {
  const q = await quoted();
  // At the limit: a coordinator may approve their own choice; nobody else without a deciding role, never the bootstrap token.
  const atLimit = await selected(q, BUDI, SARI, { amountMinor: 100_000, reason: 'includes the second visit' });
  const pat = await approvePo(db, { tenantId: TENANT, poId: atLimit, actor: PAT });
  assert.equal(!pat.ok && pat.code, 'forbidden');
  const boot = await approvePo(db, { tenantId: TENANT, poId: atLimit, actor: BOOTSTRAP });
  assert.equal(!boot.ok && boot.code, 'bootstrap_token');
  const bootSelect = await select(q, SPARK, BOOTSTRAP, { reason: 'x' });
  assert.equal(!bootSelect.ok && bootSelect.code, 'bootstrap_token');
  assert.equal((await approvePo(db, { tenantId: TENANT, poId: atLimit, actor: SARI })).ok, true);
  assert.equal((await cancelPo(db, { tenantId: TENANT, poId: atLimit, reason: 'testing the matrix', actor: SARI })).ok, true);

  // Above the limit: an admin whose token and name both differ from the chooser's.
  const above = await selected(q, BUDI, ANA, { amountMinor: 100_001, reason: 'includes the second visit and parts' });
  const coordinator = await approvePo(db, { tenantId: TENANT, poId: above, actor: SARI });
  assert.equal(!coordinator.ok && coordinator.code, 'above_limit_needs_admin');
  const self = await approvePo(db, { tenantId: TENANT, poId: above, actor: ANA });
  assert.equal(!self.ok && self.code, 'above_limit_needs_second_person');
  const sameName = await approvePo(db, { tenantId: TENANT, poId: above, actor: ANA_SECOND_TOKEN });
  assert.equal(!sameName.ok && sameName.code, 'above_limit_needs_second_person');
  await assert.rejects(
    db.query(
      `UPDATE s4_purchase_orders SET status = 'approved', approved_by = selected_by, approved_by_token = selected_by_token, approved_by_role = 'admin', approved_at = now() WHERE id = $1`,
      [above],
    ),
    /s4_purchase_orders_two_people/,
  );
  assert.equal((await approvePo(db, { tenantId: TENANT, poId: above, actor: RINA })).ok, true);
});

test('the sent PO says what was stored, in the vendor\'s thread (AC-3)', async () => {
  const q = await quoted();
  const poId = await selected(q, BUDI, SARI);
  await approvePo(db, { tenantId: TENANT, poId, actor: SARI });
  await q.h.drain();
  const [mail] = poEmails(q.h, 'issue');
  const po = (await loadPo(db, TENANT, poId))!;
  assert.equal(mail!.to, BUDI);
  assert.ok(mail!.subject.startsWith(`[${po.reference_code}]`));
  assert.equal(mail!.inReplyTo, q.invites[BUDI]!.messageId);
  for (const part of [po.reference_code, q.invites[BUDI]!.code, q.reference, 'USD 450.00', '4B', po.scope_text]) assert.ok(mail!.text.includes(part), `the PO email names ${part}`);
  assert.equal(po.status, 'sent');
  assert.ok(po.sent_at);
  const [row] = await db.query<{ status: string; provider_message_id: string }>(`SELECT status, provider_message_id FROM s4_notifications WHERE purchase_order_id = $1 AND template_key = 'po_issue'`, [poId]);
  assert.equal(row!.status, 'sent');
  assert.equal(`<${row!.provider_message_id}>`, mail!.messageId, 'stored without brackets, sent with them');
});

test('S1 changes after approval: the PO is held and not sent; approve checks again; it goes once S1 agrees (AC-9)', async () => {
  const q = await quoted();
  const poId = await selected(q, BUDI, SARI);
  await approvePo(db, { tenantId: TENANT, poId, actor: SARI });
  await changeWorkOrder(db, q.workOrderId, { assignee: 'Other Plumbing Co', requestStatus: 'assigned' });
  await q.h.drain();
  assert.equal((await issueRun(poId))!.status, 'NEEDS_HUMAN');
  assert.equal(poEmails(q.h, 'issue').length, 0);
  assert.equal((await loadPo(db, TENANT, poId))!.status, 'approved');
  const held = await db.query<{ id: string; reason: string; step_name: string }>(`SELECT id, reason, step_name FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL`, [TENANT]);
  assert.deepEqual(held.map((t) => [t.reason, t.step_name]), [['rule_conflict', 'recheck']]);

  await decideTask(db, { tenantId: TENANT, taskId: held[0]!.id, decision: 'approve', decidedBy: 'Sari (tok_sari)' });
  await q.h.drain();
  assert.equal((await issueRun(poId))!.status, 'NEEDS_HUMAN', 'still held: S1 still names someone else');
  const again = await db.query<{ id: string }>(`SELECT id FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL`, [TENANT]);
  assert.equal(again.length, 1);
  assert.notEqual(again[0]!.id, held[0]!.id);

  // Staff assign the same vendor in S1 (by its alias): the PO may go.
  await changeWorkOrder(db, q.workOrderId, { assignee: 'Budi Plumbing' });
  await decideTask(db, { tenantId: TENANT, taskId: again[0]!.id, decision: 'approve', decidedBy: 'Sari (tok_sari)' });
  await q.h.drain();
  assert.equal((await issueRun(poId))!.status, 'COMPLETED');
  assert.equal(poEmails(q.h, 'issue').length, 1);
});

test('a held PO cancelled from its page answers its task; a closed work order never gets the PO (AC-9)', async () => {
  const q = await quoted();
  const poId = await selected(q, BUDI, SARI);
  await approvePo(db, { tenantId: TENANT, poId, actor: SARI });
  await changeWorkOrder(db, q.workOrderId, { workOrderStatus: 'completed' });
  await q.h.drain();
  assert.equal((await issueRun(poId))!.status, 'NEEDS_HUMAN');
  const cancelled = await cancelPo(db, { tenantId: TENANT, poId, reason: 'work done by the caretaker', actor: SARI });
  assert.equal(cancelled.ok && cancelled.cancelEmail, false);
  await q.h.drain();
  assert.equal((await issueRun(poId))!.status, 'REJECTED');
  assert.equal((await db.query(`SELECT 1 FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL`, [TENANT])).length, 0, 'no task left behind');
  assert.equal(poEmails(q.h, 'issue').length + poEmails(q.h, 'cancel').length, 0);
});

test('a price correction while the PO waits for approval refuses the approval', async () => {
  const q = await quoted();
  const poId = await selected(q, BUDI, SARI);
  await q.h.send(vendorEmail({ from: BUDI, inReplyTo: q.invites[BUDI]!.messageId, text: quoteText('480.00') }));
  await q.h.drain();
  const open = await approvePo(db, { tenantId: TENANT, poId, actor: SARI });
  assert.equal(!open.ok && open.code, 'vendor_message_open');
  const [task] = await db.query<{ id: string }>(`SELECT id FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL`, [TENANT]);
  await decideTask(db, { tenantId: TENANT, taskId: task!.id, decision: 'approve', decidedBy: 'Sari (tok_sari)' });
  await q.h.drain();
  const superseded = await approvePo(db, { tenantId: TENANT, poId, actor: SARI });
  assert.equal(!superseded.ok && superseded.code, 'quote_not_active');
});

test('a PO cancelled after it was sent, then a new PO to the same vendor: both PO emails really go out', async () => {
  const q = await quoted();
  const first = await selected(q, BUDI, SARI);
  await approvePo(db, { tenantId: TENANT, poId: first, actor: SARI });
  await q.h.drain();
  const cancelled = await cancelPo(db, { tenantId: TENANT, poId: first, reason: 'wrong scope written', actor: SARI });
  assert.equal(cancelled.ok && cancelled.cancelEmail, true);
  await q.h.drain();
  const second = await selected(q, BUDI, SARI);
  await approvePo(db, { tenantId: TENANT, poId: second, actor: SARI });
  await q.h.drain();
  const issued = poEmails(q.h, 'issue');
  assert.equal(issued.length, 2);
  assert.notEqual(issued[0]!.subject, issued[1]!.subject, 'two PO numbers');
  assert.equal(poEmails(q.h, 'cancel').filter((m) => m.to === BUDI).length, 1);
});

test('cancelling while the send run is executing is refused; a moment later it works and nothing is sent', async () => {
  const q = await quoted();
  const poId = await selected(q, BUDI, SARI);
  await approvePo(db, { tenantId: TENANT, poId, actor: SARI });
  const run = (await issueRun(poId))!;
  await db.query(`UPDATE workflow_runs SET status = 'EXECUTING' WHERE id = $1`, [run.id]);
  const busy = await cancelPo(db, { tenantId: TENANT, poId, reason: 'changed my mind', actor: SARI });
  assert.equal(!busy.ok && busy.code, 'sending_now');
  await db.query(`UPDATE workflow_runs SET status = 'RECEIVED' WHERE id = $1`, [run.id]);
  const done = await cancelPo(db, { tenantId: TENANT, poId, reason: 'changed my mind', actor: SARI });
  assert.equal(done.ok && done.cancelEmail, false);
  await q.h.drain();
  assert.equal(poEmails(q.h, 'issue').length, 0);
});

test('accepted, then cancelled: the request opens again; the closing notice goes only to invitations that may get it', async () => {
  const q = await quoted({ [BUDI]: '450.00' });
  // Spark declined on the phone; Coolair never answered.
  await db.query(`UPDATE s4_rfq_vendors SET status = 'declined' WHERE id = $1`, [q.invites[SPARK]!.id]);
  const poId = await selected(q, BUDI, SARI, { reason: 'only quote received' });
  await approvePo(db, { tenantId: TENANT, poId, actor: SARI });
  await q.h.drain();
  const early = await notifyClosed(db, { tenantId: TENANT, rfqId: q.rfqId, actor: SARI });
  assert.equal(!early.ok && early.code, 'rfq_not_closed');
  assert.equal((await answerPo(db, { tenantId: TENANT, poId, answer: 'accepted', note: 'Budi accepted by email', actor: SARI })).ok, true);
  const [completed] = await db.query<{ status: string }>('SELECT status FROM s4_rfqs WHERE id = $1', [q.rfqId]);
  assert.equal(completed!.status, 'completed');
  await notifyClosed(db, { tenantId: TENANT, rfqId: q.rfqId, actor: SARI });
  await notifyClosed(db, { tenantId: TENANT, rfqId: q.rfqId, actor: SARI });
  await q.h.drain();
  assert.deepEqual(poEmails(q.h, 'closed').map((m) => m.to), [COOLAIR]);

  const refusedRfq = await cancelRfq(db, { tenantId: TENANT, rfqId: q.rfqId, reason: 'no longer needed', actor: SARI });
  assert.equal(!refusedRfq.ok && refusedRfq.code, 'po_active');
  const cancelled = await cancelPo(db, { tenantId: TENANT, poId, reason: 'owner fixed it himself', actor: SARI });
  assert.equal(cancelled.ok && cancelled.cancelEmail, true);
  const [reopened] = await db.query<{ status: string; completed_at: Date | null }>('SELECT status, completed_at FROM s4_rfqs WHERE id = $1', [q.rfqId]);
  assert.deepEqual([reopened!.status, reopened!.completed_at], ['open', null]);
  await q.h.drain();
  assert.equal(poEmails(q.h, 'cancel').filter((m) => m.to === BUDI).length, 1);
  assert.equal((await markMismatchHandled(db, { tenantId: TENANT, poId, note: 'S1 cannot change the vendor yet; told the caretaker', actor: SARI })).ok, true);
  assert.equal((await cancelRfq(db, { tenantId: TENANT, rfqId: q.rfqId, reason: 'no longer needed', actor: SARI })).ok, true);
});

test('a refused PO declines the invitation and withdraws its quote; the request stays open', async () => {
  const q = await quoted();
  const poId = await selected(q, BUDI, SARI);
  await approvePo(db, { tenantId: TENANT, poId, actor: SARI });
  await q.h.drain();
  const early = await answerPo(db, { tenantId: TENANT, poId, answer: 'refused', note: '', actor: SARI });
  assert.equal(!early.ok && early.code, 'invalid_note');
  assert.equal((await answerPo(db, { tenantId: TENANT, poId, answer: 'refused', note: 'Budi is fully booked (phone)', actor: SARI })).ok, true);
  const [invitation] = await db.query<{ status: string }>('SELECT status FROM s4_rfq_vendors WHERE id = $1', [q.invites[BUDI]!.id]);
  assert.equal(invitation!.status, 'declined');
  const [quote] = await db.query<{ status: string }>('SELECT status FROM s4_quotes WHERE id = $1', [q.quoteOf[BUDI]]);
  assert.equal(quote!.status, 'withdrawn');
  const [rfq] = await db.query<{ status: string }>('SELECT status FROM s4_rfqs WHERE id = $1', [q.rfqId]);
  assert.equal(rfq!.status, 'open');
  // Spark can now be chosen; it is the only active quote, so a reason is required.
  const noReason = await select(q, SPARK, SARI);
  assert.equal(!noReason.ok && noReason.code, 'reason_required');
  assert.equal((await select(q, SPARK, SARI, { reason: 'Budi refused the order' })).ok, true);
});

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { decideTask } from '../../../platform/hitl/service.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { TransientError } from '../../../shared/errors.ts';
import { buildPdf, linesToPdf } from '../../../dev/pdf-writer.ts';
import {
  addWorkOrder,
  invoiceEmail,
  invoiceJson,
  invoiceLines,
  invoiceStatus,
  pdfAttachment,
  s2Harness,
  s2TestConfig,
  seedS2,
} from './harness.ts';

const TENANT = 'tnt_s2';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedS2(db, TENANT);
});

afterEach(async () => {
  await db.close();
});

/** A scripted model; a function answers by what the document says, so the order runs are claimed in does not matter. */
function harness(responses: string[] | ((documentText: string) => string), failWith?: Error) {
  const llm = typeof responses === 'function'
    ? new FakeLlmProvider((request) => responses(request.user), failWith)
    : new FakeLlmProvider(responses, failWith);
  return s2Harness(db, s2TestConfig(TENANT), llm);
}

async function openTask(): Promise<{ id: string; reason: string; proposed: { reasons: string[]; candidates: { work_order_id: string; reference_code: string }[] } }> {
  const rows = await db.query<{ id: string; reason: string; proposed: { reasons: string[]; candidates: { work_order_id: string; reference_code: string }[] } }>(
    `SELECT h.id, h.reason, h.proposed FROM hitl_tasks h JOIN workflow_runs r ON r.id = h.run_id
      WHERE h.tenant_id = $1 AND r.system_key = 's2-invoices' AND h.decision IS NULL AND h.decided_at IS NULL`,
    [TENANT],
  );
  assert.equal(rows.length, 1, 'exactly one open S2 task');
  return rows[0]!;
}

test('S2: a clean invoice with one MR for a completed work order of the same vendor is matched without a person', async () => {
  const { workOrderId } = await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson()]);
  const routed = await h.send(invoiceEmail());
  assert.equal(routed.kind, 'routed');
  await h.drain();

  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'matched');
  const row = await db.query<{ total_minor: string; tax_minor: string; currency: string; mr_reference: string; vendor_id: string; invoice_date: string }>(
    `SELECT total_minor::text, tax_minor::text, currency, mr_reference, vendor_id, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date
       FROM s2_invoices WHERE id = $1`,
    [invoice!.id],
  );
  assert.equal(row[0]!.total_minor, '49500');
  assert.equal(row[0]!.tax_minor, '4500');
  assert.equal(row[0]!.currency, 'USD');
  assert.equal(row[0]!.mr_reference, 'MR-2026-0001');
  assert.equal(row[0]!.invoice_date, '2026-11-10');
  const match = await db.query<{ work_order_id: string; matched_by: string }>(
    `SELECT work_order_id, matched_by FROM s2_invoice_matches WHERE invoice_id = $1 AND status = 'active'`,
    [invoice!.id],
  );
  assert.deepEqual(match[0], { work_order_id: workOrderId, matched_by: 'system' });
  const checks = await db.query<{ result: string }>('SELECT result FROM s2_invoice_checks WHERE invoice_id = $1', [invoice!.id]);
  assert.equal(checks.length, 16);
  assert.ok(checks.every((check) => check.result === 'pass'));
  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE system_key = $1', ['s2-invoices']);
  assert.equal(run[0]!.status, 'COMPLETED');
});

test('S2: without an MR reference nothing is guessed, even with exactly one candidate; a person picks it', async () => {
  const { workOrderId } = await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson({ mr: null })]);
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines({ mr: null })), text: 'Invoice attached.' }));
  await h.drain();

  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'needs_review');
  assert.deepEqual(invoice!.review_reasons, ['no_reference']);
  const task = await openTask();
  assert.equal(task.proposed.candidates.length, 1);
  assert.equal(task.proposed.candidates[0]!.work_order_id, workOrderId);

  await decideTask(db, { tenantId: TENANT, taskId: task.id, decision: 'approve', payload: { work_order_id: workOrderId }, decidedBy: 'ap@example.com' });
  await h.drain();
  const [after] = await invoiceStatus(db, TENANT);
  assert.equal(after!.status, 'matched');
  const match = await db.query<{ matched_by: string; decided_by: string; overridden_checks: string[] }>(
    `SELECT matched_by, decided_by, overridden_checks FROM s2_invoice_matches WHERE invoice_id = $1`,
    [after!.id],
  );
  assert.deepEqual(match[0], { matched_by: 'human', decided_by: 'ap@example.com', overridden_checks: ['mr_reference'] });
});

test('S2: the MR may come from the email when the only PDF names none', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson({ mr: null })]);
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines({ mr: null })), subject: 'Invoice for MR 2026 0001' }));
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'matched');
});

test('S2: an MR the model invents is ignored; only references the code finds in the text count', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson({ mr: null }, { work_order_references: ['MR-2026-0001'] })]);
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines({ mr: null })), text: null }));
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'needs_review');
  assert.deepEqual(invoice!.review_reasons, ['no_reference']);
});

test('S2: every failed check is listed, and a work order not yet completed or of another vendor never matches', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001', status: 'assigned', assignee: 'Spark Electrical' });
  const h = harness([invoiceJson()]);
  await h.send(invoiceEmail());
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'needs_review');
  assert.deepEqual(invoice!.review_reasons.sort(), ['vendor_mismatch', 'work_not_completed']);
});

test('S2: an MR of another tenant is not found, and the work order stays untouched', async () => {
  await seedS2(db, 'tnt_other', { s1Address: 'maintenance@other.example', s2Address: 'maintenance+invoices@other.example' });
  await addWorkOrder(db, 'tnt_other', { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson()]);
  await h.send(invoiceEmail());
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'needs_review');
  assert.deepEqual(invoice!.review_reasons, ['reference_not_found']);
  const matches = await db.query('SELECT id FROM s2_invoice_matches');
  assert.equal(matches.length, 0);
});

test('S2: the total must be written in the document, and the numbers must add up', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  // The model "reads" 945.00 where the PDF says 495.00.
  const invented = harness([invoiceJson({ total: '945.00' })]);
  await invented.send(invoiceEmail());
  await invented.drain();
  const [first] = await invoiceStatus(db, TENANT);
  assert.equal(first!.status, 'needs_review');
  assert.ok(first!.review_reasons.includes('amount_not_in_text'));
  assert.ok(first!.review_reasons.includes('arithmetic_mismatch'));

  // Printed this way by the vendor: 450 + 45 is not 500.
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0002' });
  const wrong = { number: 'INV-2002', mr: 'MR-2026-0002', total: '500.00' };
  const sums = harness([invoiceJson(wrong)]);
  await sums.send(invoiceEmail({ pdf: linesToPdf(invoiceLines(wrong)) }));
  await sums.drain();
  const second = (await invoiceStatus(db, TENANT))[1]!;
  assert.deepEqual(second.review_reasons, ['arithmetic_mismatch']);
});

test('S2: above the value threshold a person always decides', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const big = { subtotal: '1000.00', tax: '0.01', total: '1000.01', lineAmount: '1000.00' };
  const h = harness([invoiceJson(big)]);
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines(big)) }));
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.deepEqual(invoice!.review_reasons, ['threshold_exceeded']);
  assert.equal((await openTask()).reason, 'threshold_exceeded');
});

test('S2: exactly at the threshold the invoice is matched', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const limit = { subtotal: '1000.00', tax: null, total: '1000.00', lineAmount: '1000.00' };
  const h = harness([invoiceJson(limit)]);
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines(limit)) }));
  await h.drain();
  assert.equal((await invoiceStatus(db, TENANT))[0]!.status, 'matched');
});

test('S2: the same email five times is one invoice; the same PDF in another email is a duplicate, never payable twice', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson()]);
  const email = invoiceEmail({ messageId: 'same.1@vendor.example' });
  for (let i = 0; i < 5; i += 1) await h.send(email);
  await h.drain();
  assert.equal((await invoiceStatus(db, TENANT)).length, 1);

  await h.send(invoiceEmail({ messageId: 'reminder.2@vendor.example', subject: 'Reminder: invoice INV-1001' }));
  await h.drain();
  const [original, reminder] = await invoiceStatus(db, TENANT);
  assert.equal(original!.status, 'matched');
  assert.equal(reminder!.status, 'duplicate');
  assert.equal(reminder!.duplicate_of, original!.id);
  const payable = await db.query(`SELECT id FROM s2_invoices WHERE tenant_id = $1 AND status IN ('matched','exported')`, [TENANT]);
  assert.equal(payable.length, 1);
});

test('S2: a re-typed copy (new PDF, same vendor, number and total) is a duplicate; the same number with a new total waits for a person', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness((text) => (text.includes('505.00') ? invoiceJson({ subtotal: '460.00', lineAmount: '460.00', total: '505.00' }) : invoiceJson()));
  await h.send(invoiceEmail());
  await h.drain();
  const copy = linesToPdf([...invoiceLines(), 'COPY']);
  await h.send(invoiceEmail({ pdf: copy, messageId: 'copy@vendor.example' }));
  await h.drain();
  const corrected = { subtotal: '460.00', lineAmount: '460.00', total: '505.00' };
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines(corrected)), messageId: 'corrected@vendor.example' }));
  await h.drain();
  const [, retyped, correction] = await invoiceStatus(db, TENANT);
  assert.equal(retyped!.status, 'duplicate');
  assert.equal(correction!.status, 'needs_review');
  assert.ok(correction!.review_reasons.includes('possible_duplicate'));
  assert.ok(correction!.review_reasons.includes('already_invoiced'));
});

test('S2: a copy marked duplicate never turns its original into a duplicate when the original is checked again', async () => {
  // Found in the first S2 wave (19 November 2026): both ended as duplicates, nothing payable.
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001', status: 'assigned' });
  const h = harness([invoiceJson()]);
  await h.send(invoiceEmail());
  await h.drain();
  await h.send(invoiceEmail({ pdf: linesToPdf([...invoiceLines(), 'COPY']), messageId: 'copy@vendor.example' }));
  await h.drain();
  const [original, copy] = await invoiceStatus(db, TENANT);
  assert.equal(original!.status, 'needs_review');
  assert.equal(copy!.status, 'duplicate');
  assert.equal(copy!.duplicate_of, original!.id);

  await db.query(`UPDATE s1_work_orders SET status = 'completed', completed_at = now() WHERE tenant_id = $1`, [TENANT]);
  const task = await openTask();
  await decideTask(db, { tenantId: TENANT, taskId: task.id, decision: 'edit', payload: { mr_reference: 'MR-2026-0001' }, decidedBy: 'ap@example.com' });
  await h.drain();
  const [after] = await invoiceStatus(db, TENANT);
  assert.equal(after!.status, 'matched');
  assert.equal(after!.duplicate_of, null);
});

test('S2: a scan, a locked PDF and a broken PDF are kept and sent to a person as unreadable, without calling the model', async () => {
  const h = harness([invoiceJson()]);
  const scan = buildPdf([{ rects: [{ x: 50, y: 300, width: 400, height: 300 }] }]);
  const locked = linesToPdf(invoiceLines(), { encrypted: true });
  const broken = Buffer.from('%PDF-1.4 not really');
  await h.send(invoiceEmail({ attachments: [pdfAttachment(scan, 'scan.pdf'), pdfAttachment(locked, 'locked.pdf'), pdfAttachment(broken, 'broken.pdf')] }));
  await h.drain();
  const invoices = await invoiceStatus(db, TENANT);
  assert.equal(invoices.length, 3);
  assert.ok(invoices.every((invoice) => invoice.status === 'needs_review' && invoice.review_reasons[0] === 'unreadable'));
  const statuses = await db.query<{ text_status: string }>(
    `SELECT text_status FROM s2_invoice_documents WHERE tenant_id = $1 AND is_invoice_source ORDER BY filename`,
    [TENANT],
  );
  assert.deepEqual(statuses.map((s) => s.text_status), ['corrupt', 'encrypted', 'no_text']);
  assert.equal(h.llm.requests.length, 0);
});

test('S2: an invoice written in the email body is read like a PDF', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson()]);
  await h.send(invoiceEmail({ pdf: null, text: invoiceLines().join('\n') }));
  await h.drain();
  assert.equal((await invoiceStatus(db, TENANT))[0]!.status, 'matched');
  const document = await db.query<{ kind: string }>('SELECT kind FROM s2_invoice_documents WHERE tenant_id = $1', [TENANT]);
  assert.equal(document[0]!.kind, 'email_body');
});

test('S2: a correction is checked again; when it passes the invoice is matched in the name of the person', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0007' });
  // The vendor wrote the wrong MR on the invoice.
  const h = harness([invoiceJson({ mr: 'MR-2026-0070' })]);
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines({ mr: 'MR-2026-0070' })) }));
  await h.drain();
  const task = await openTask();
  assert.deepEqual((await invoiceStatus(db, TENANT))[0]!.review_reasons, ['reference_not_found']);

  await decideTask(db, { tenantId: TENANT, taskId: task.id, decision: 'edit', payload: { mr_reference: 'MR-2026-0007' }, decidedBy: 'ap@example.com' });
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'matched');
  const rounds = await db.query<{ round: number }>('SELECT DISTINCT round FROM s2_invoice_checks WHERE invoice_id = $1 ORDER BY round', [invoice!.id]);
  assert.deepEqual(rounds.map((r) => r.round), [1, 2]);
});

test('S2: a correction that still fails opens a new task; a rejection needs a reason and frees nothing', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001', status: 'assigned' });
  const h = harness([invoiceJson()]);
  await h.send(invoiceEmail());
  await h.drain();
  const first = await openTask();
  await decideTask(db, { tenantId: TENANT, taskId: first.id, decision: 'edit', payload: { invoice_number: 'INV-1001A' }, decidedBy: 'ap@example.com' });
  await h.drain();
  const second = await openTask();
  assert.notEqual(second.id, first.id);
  assert.deepEqual((await invoiceStatus(db, TENANT))[0]!.review_reasons, ['work_not_completed']);

  await decideTask(db, {
    tenantId: TENANT,
    taskId: second.id,
    decision: 'reject',
    payload: { reason_code: 'other', note: 'Work is not finished; vendor will resend.' },
    decidedBy: 'ap@example.com',
  });
  await h.drain();
  const rejected = await db.query<{ status: string; rejected_reason_code: string }>(
    'SELECT status, rejected_reason_code FROM s2_invoices WHERE tenant_id = $1',
    [TENANT],
  );
  assert.deepEqual(rejected[0], { status: 'rejected', rejected_reason_code: 'other' });
  const run = await db.query<{ status: string }>(`SELECT status FROM workflow_runs WHERE system_key = 's2-invoices'`);
  assert.equal(run[0]!.status, 'REJECTED');
});

test('S2: a review task stays open as long as the tenant\'s configuration says: seven days, not the platform\'s 24 hours', async () => {
  const hoursOpen = async (): Promise<number> => {
    const [row] = await db.query<{ hours: number }>(
      `SELECT round(extract(epoch FROM expires_at - created_at) / 3600)::int AS hours FROM hitl_tasks WHERE tenant_id = $1 AND decided_at IS NULL`,
      [TENANT],
    );
    return row!.hours;
  };
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001', status: 'assigned' });
  const h = harness([invoiceJson()]);
  await h.send(invoiceEmail());
  await h.drain();
  assert.equal(await hoursOpen(), 168);

  // The second question of the same run follows the configuration of that moment.
  await db.query(`UPDATE tenant_systems SET config = config || '{"review_expiry_hours": 72}' WHERE tenant_id = $1 AND system_key = 's2-invoices'`, [TENANT]);
  await decideTask(db, { tenantId: TENANT, taskId: (await openTask()).id, decision: 'edit', payload: { invoice_number: 'INV-1001A' }, decidedBy: 'ap@example.com' });
  await h.drain();
  assert.equal(await hoursOpen(), 72);
});

test('S2: the timeline names S2\'s own reason for a review; the platform\'s category stays in the payload', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001', status: 'assigned' });
  const h = harness([invoiceJson()]);
  await h.send(invoiceEmail());
  await h.drain();
  const [opened] = await db.query<{ reason: string; payload: { reasons: string[]; platform_reason: string } }>(
    `SELECT reason, payload FROM s2_invoice_events WHERE tenant_id = $1 AND event_type = 'review_opened'`,
    [TENANT],
  );
  assert.equal(opened!.reason, 'work_not_completed');
  assert.deepEqual(opened!.payload.reasons, ['work_not_completed']);
  assert.equal(opened!.payload.platform_reason, (await openTask()).reason);
});

test('S2: a missing S1 view is a broken contract, never "no such work order"', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson()]);
  await h.send(invoiceEmail());
  await db.query('ALTER VIEW s1_work_order_lookup_v1 RENAME TO s1_work_order_lookup_v1_hidden');
  try {
    await h.drain();
  } finally {
    await db.query('ALTER VIEW s1_work_order_lookup_v1_hidden RENAME TO s1_work_order_lookup_v1');
  }
  const dlq = await db.query<{ failure_class: string; reason: string }>('SELECT failure_class, reason FROM dlq_items WHERE tenant_id = $1', [TENANT]);
  assert.equal(dlq.length, 1);
  assert.equal(dlq[0]!.failure_class, 'permanent');
  assert.match(dlq[0]!.reason, /contract s1_work_order_lookup_v1 is broken/);
  assert.equal((await invoiceStatus(db, TENANT))[0]!.status, 'received', 'nothing was decided on a broken view');
});

test('S2: two invoices for one work order processed together: exactly one is matched', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const second = { number: 'INV-1002', subtotal: '300.00', tax: '30.00', total: '330.00', lineAmount: '300.00' };
  const h = harness((text) => (text.includes('INV-1002') ? invoiceJson(second) : invoiceJson()));
  await h.send(invoiceEmail());
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines(second)) }));
  await h.drain();
  const invoices = await invoiceStatus(db, TENANT);
  assert.deepEqual(invoices.map((i) => i.status).sort(), ['matched', 'needs_review']);
  assert.ok(invoices.find((i) => i.status === 'needs_review')!.review_reasons.includes('already_invoiced'));
  const active = await db.query(`SELECT id FROM s2_invoice_matches WHERE status = 'active'`);
  assert.equal(active.length, 1);
});

test('S2: the model down means a scheduled retry, not a lost invoice', async () => {
  const h = harness([invoiceJson()], new TransientError('gateway down'));
  await h.send(invoiceEmail());
  await h.drain();
  const run = await db.query<{ status: string }>(`SELECT status FROM workflow_runs WHERE system_key = 's2-invoices'`);
  assert.equal(run[0]!.status, 'RETRY_SCHEDULED');
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'received');
});

test('S2: an unknown vendor waits for a person as a master-data question', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const h = harness([invoiceJson({ vendor: 'Totally New Handyman' })]);
  await h.send(invoiceEmail({ from: 'new@handyman.example', pdf: linesToPdf(invoiceLines({ vendor: 'Totally New Handyman' })) }));
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.deepEqual(invoice!.review_reasons, ['unknown_vendor']);
  assert.equal((await openTask()).reason, 'master_data_change');
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { routeEmail } from '../../../platform/adapters/email/router.ts';
import { FakeMailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { decideTask } from '../../../platform/hitl/service.ts';
import { FakeLlmProvider, type LlmRequest } from '../../../platform/llm/types.ts';
import { replayDlq } from '../../../platform/orchestration/dlq.ts';
import { runOnce } from '../../../platform/orchestration/worker.ts';
import { emailHandlersOf, pipelinesOf } from '../../../platform/system-module.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { TransientError } from '../../../shared/errors.ts';
import { buildPdf, linesToPdf } from '../../../dev/pdf-writer.ts';
import { SYSTEMS } from '../../registry.ts';
import { loadS4Config } from '../domain/config.ts';
import type { VendorReplyExtraction } from '../domain/extraction-schema.ts';
import { ownAddresses } from '../state/own-addresses.ts';
import { recordQuote } from '../state/quotes.ts';
import { createRfqDraft, sendRfq } from '../state/rfqs.ts';
import { unreconciledEmails } from '../steps/decide.ts';
import { S1_ADDRESS, S2_ADDRESS, S4_ADDRESS, addOpenWorkOrder, s4TestConfig, seedS4 } from './harness.ts';

const TENANT = 'tnt_s4reply';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});

afterEach(async () => {
  await db.close();
});

const BUDI = 'quotes@budiplumbing.example';
const SPARK = 'quotes@spark.example';
const COOLAIR = 'quotes@coolair.example';

type Invite = { id: string; code: string; messageId: string };
type Opened = { rfqId: string; code: string; invites: Record<string, Invite> };

/** The model's answer: a perfect copy of a quote unless told otherwise. */
function quote(overrides: Partial<VendorReplyExtraction> = {}): string {
  const value: VendorReplyExtraction = {
    message_kind: 'quote',
    total_as_written: '450.00',
    subtotal_as_written: null,
    tax_as_written: null,
    lines: [],
    currency_as_written: 'USD',
    tax_statement_as_written: 'including GST',
    price_condition_as_written: null,
    available_from_as_written: null,
    valid_until_as_written: null,
    confidence: { message_kind: 0.95 },
    ...overrides,
  };
  return JSON.stringify(value);
}

const QUOTE_TEXT = 'Hi,\n\nOur price for the cartridge replacement is USD 450.00 including GST.\n\nRegards,\nBudi';

let counter = 0;
function vendorEmail(input: { from?: string; to?: string[]; subject?: string | null; text?: string | null; inReplyTo?: string | null; messageId?: string; attachments?: InboundEmail['attachments']; date?: Date } = {}): InboundEmail {
  counter += 1;
  return {
    messageId: input.messageId ?? `reply.${counter}.${Date.now()}@vendor.example`,
    from: { address: input.from ?? BUDI, name: null },
    to: (input.to ?? [S4_ADDRESS]).map((address) => ({ address, name: null })),
    subject: input.subject === undefined ? 'Re: Request for quote' : input.subject,
    date: input.date ?? new Date(),
    text: input.text === undefined ? QUOTE_TEXT : input.text,
    html: null,
    inReplyTo: input.inReplyTo === undefined ? null : input.inReplyTo,
    references: [],
    autoSubmitted: null,
    precedence: null,
    listId: null,
    contentType: null,
    attachments: input.attachments ?? [],
  };
}

function attachment(content: Buffer, filename: string, mimeType = 'application/pdf'): InboundEmail['attachments'][number] {
  return { filename, mimeType, bytes: content.length, checksumSha256: createHash('sha256').update(content).digest('hex'), content };
}

function harness(llm: FakeLlmProvider = new FakeLlmProvider([quote()])) {
  const config = s4TestConfig(TENANT);
  const mail = new FakeMailSender();
  return {
    llm,
    mail,
    send: (email: InboundEmail) => routeEmail({ db, config }, email, emailHandlersOf(SYSTEMS)),
    async drain() {
      for (let round = 0; round < 10; round += 1) {
        const outcomes = await runOnce({ db, config, llm, mail }, pipelinesOf(SYSTEMS), { limit: 20 });
        if (outcomes.length === 0) return;
      }
      throw new Error('pipeline did not settle');
    },
  };
}

/** A sent request for quotes to Budi, Spark and Coolair, with the Message-ID of each invitation. */
async function openRfq(): Promise<Opened> {
  const { propertyId } = await seedS4(db, TENANT, { fromAlias: true });
  const { workOrderId } = await addOpenWorkOrder(db, TENANT, { propertyId });
  const vendors = await db.query<{ vendor_id: string; name: string }>('SELECT vendor_id, name FROM s2_vendor_lookup_v1 WHERE tenant_id = $1', [TENANT]);
  const id = (name: string) => vendors.find((v) => v.name === name)!.vendor_id;
  const created = await createRfqDraft(db, {
    tenantId: TENANT,
    workOrderId,
    scope: 'Replace the kitchen mixer tap cartridge; the tap drips under the sink.',
    vendors: [
      { vendorId: id('Budi Plumbing Services'), email: BUDI },
      { vendorId: id('Spark Electrical Pty Ltd'), email: SPARK },
      { vendorId: id('Coolair HVAC'), email: COOLAIR },
    ],
    actor: 'Sari (tok_sari)',
    ownAddresses: await ownAddresses(db, [S1_ADDRESS]),
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  const { rfqId, code } = created as { rfqId: string; code: string };
  const sent = await sendRfq(db, { tenantId: TENANT, rfqId, deadlineHours: 72, actor: 'Sari (tok_sari)', config: await loadS4Config(db, TENANT) });
  assert.equal(sent.ok, true);
  const h = harness(new FakeLlmProvider([]));
  await h.drain();
  const rows = await db.query<{ id: string; code: string; vendor_email: string }>('SELECT id, code, vendor_email FROM s4_rfq_vendors WHERE rfq_id = $1', [rfqId]);
  const invites: Record<string, Invite> = {};
  for (const row of rows) {
    const mail = h.mail.sent.find((m) => m.to === row.vendor_email);
    assert.ok(mail, `invitation to ${row.vendor_email} was sent`);
    invites[row.vendor_email] = { id: row.id, code: row.code, messageId: `<${mail.messageId}>` };
  }
  return { rfqId, code, invites };
}

async function messages(): Promise<{ id: string; status: string; review_reasons: string[]; rfq_vendor_id: string | null; sender_verified: boolean; is_late: boolean }[]> {
  return db.query('SELECT id, status, review_reasons, rfq_vendor_id, sender_verified, is_late FROM s4_messages WHERE tenant_id = $1 ORDER BY received_at, created_at, id', [TENANT]);
}

async function quotes(): Promise<{ rfq_vendor_id: string; total_minor: string; status: string; total_source: string; is_late: boolean; recorded_by: string | null }[]> {
  return db.query('SELECT rfq_vendor_id, total_minor, status, total_source, is_late, recorded_by FROM s4_quotes WHERE tenant_id = $1 ORDER BY created_at', [TENANT]);
}

async function openTasks(): Promise<{ id: string; reason: string }[]> {
  return db.query(`SELECT id, reason FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL ORDER BY created_at`, [TENANT]);
}

async function messageRuns(): Promise<{ id: string; status: string }[]> {
  return db.query(`SELECT r.id, r.status FROM workflow_runs r JOIN events e ON e.id = r.event_id WHERE r.tenant_id = $1 AND e.type = 'procurement.message.received' ORDER BY r.created_at`, [TENANT]);
}

test('intake: the same email 5 times is one message; one email to S2 and S4 is read by both once; an email only to S1 is no S4 message (AC-7, AC-12)', async () => {
  const { invites } = await openRfq();
  const h = harness();
  const reply = vendorEmail({ inReplyTo: invites[BUDI]!.messageId });
  for (let i = 0; i < 5; i += 1) await h.send(reply);
  assert.equal((await messages()).length, 1);

  const both = vendorEmail({ to: [S2_ADDRESS, S4_ADDRESS], inReplyTo: invites[SPARK]!.messageId, from: SPARK });
  await h.send(both);
  await h.send(both);
  const events = await db.query<{ external_id: string }>('SELECT external_id FROM events WHERE tenant_id = $1 AND external_id LIKE $2 ORDER BY external_id', [TENANT, `${both.messageId}%`]);
  assert.deepEqual(events.map((e) => e.external_id), [`${both.messageId}#body`, `${both.messageId}#procurement`]);

  await h.send(vendorEmail({ to: [S1_ADDRESS], text: 'The tap in unit 4B is leaking again.' }));
  assert.equal((await messages()).length, 2);
  assert.deepEqual(await unreconciledEmails(db, TENANT), { events: 2, messages: 2 });
});

test('a clear reply in the invitation thread is recorded without a person (AC-3)', async () => {
  const { invites } = await openRfq();
  const h = harness();
  await h.send(vendorEmail({ inReplyTo: invites[BUDI]!.messageId }));
  await h.drain();
  const [message] = await messages();
  assert.equal(message!.status, 'recorded');
  assert.equal(message!.rfq_vendor_id, invites[BUDI]!.id);
  assert.equal(message!.sender_verified, true);
  const [recorded] = await quotes();
  assert.equal(Number(recorded!.total_minor), 45_000);
  assert.equal(recorded!.total_source, 'model');
  assert.equal(recorded!.recorded_by, null);
  const checks = await db.query<{ check_key: string; result: string }>('SELECT check_key, result FROM s4_message_checks WHERE message_id = $1 AND round = 1', [message!.id]);
  assert.equal(checks.length, 12);
  assert.ok(checks.every((c) => c.result !== 'fail'));
  const [invitation] = await db.query<{ status: string; first_reply_at: Date | null }>('SELECT status, first_reply_at FROM s4_rfq_vendors WHERE id = $1', [invites[BUDI]!.id]);
  assert.equal(invitation!.status, 'quoted');
  assert.ok(invitation!.first_reply_at);
  assert.deepEqual((await messageRuns()).map((r) => r.status), ['COMPLETED']);
});

test('a quote in a PDF is read from the PDF and the file stays linked to the message', async () => {
  const { invites } = await openRfq();
  const h = harness();
  const pdf = linesToPdf(['Budi Plumbing Services', `Quote for ${invites[BUDI]!.code}`, 'Replace mixer tap cartridge', 'Total USD 450.00 including GST']);
  await h.send(vendorEmail({ text: 'Please see our quote attached.', subject: 'Quote', attachments: [attachment(pdf, 'quote.pdf')] }));
  await h.drain();
  const [message] = await messages();
  assert.equal(message!.status, 'recorded', JSON.stringify(message));
  assert.equal(message!.rfq_vendor_id, invites[BUDI]!.id, 'the code inside the PDF identifies the invitation');
  const docs = await db.query<{ text_status: string; storage_path: string | null }>('SELECT text_status, storage_path FROM s4_message_documents WHERE message_id = $1', [message!.id]);
  assert.equal(docs.length, 1);
  assert.equal(docs[0]!.text_status, 'ok');
  assert.ok(docs[0]!.storage_path);
  assert.match(h.llm.requests[0]!.user, /PDF attachment name: quote\.pdf/);
});

test('identification: another vendor\'s code, the right thread from another address, code against thread, an unknown sender: all queued, no quote on a wrong invitation, the unknown sender never reaches the model (AC-5)', async () => {
  const { invites } = await openRfq();
  const llm = new FakeLlmProvider([quote()]);
  const h = harness(llm);
  // Spark writes Budi's code.
  await h.send(vendorEmail({ from: SPARK, subject: `Re: [${invites[BUDI]!.code}] Request for quote` }));
  // Budi's thread, from an address the invitation was not sent to.
  await h.send(vendorEmail({ from: 'office@coolair.example', inReplyTo: invites[BUDI]!.messageId }));
  // Budi's thread, Spark's code.
  await h.send(vendorEmail({ inReplyTo: invites[BUDI]!.messageId, subject: `Re: [${invites[SPARK]!.code}] Request for quote` }));
  await h.drain();
  const before = llm.requests.length;
  await h.send(vendorEmail({ from: 'stranger@unknown.example', text: 'We can do it for USD 300.00 including GST.' }));
  await h.drain();
  assert.equal(llm.requests.length, before, 'the unknown sender is never sent to the model');

  const all = await messages();
  assert.deepEqual(all.map((m) => m.status), ['needs_review', 'needs_review', 'needs_review', 'needs_review']);
  assert.deepEqual(all.map((m) => m.review_reasons[0]), ['sender_mismatch', 'sender_mismatch', 'reference_conflict', 'unknown_sender']);
  assert.ok(all.every((m) => !m.sender_verified));
  assert.deepEqual(await quotes(), []);
  assert.equal((await openTasks()).length, 4);
});

test('a model that invents a price, adds up a total or is unsure of the kind sends the email to a person (AC-4)', async () => {
  const { invites } = await openRfq();
  const llm = new FakeLlmProvider((request: LlmRequest) => {
    if (request.user.includes('invented')) return quote({ total_as_written: '380.00' });
    if (request.user.includes('unsure')) return quote({ confidence: { message_kind: 0.4 } });
    return quote({ message_kind: 'quote', total_as_written: null });
  });
  const h = harness(llm);
  await h.send(vendorEmail({ inReplyTo: invites[BUDI]!.messageId, text: `${QUOTE_TEXT}\n(invented)` }));
  await h.send(vendorEmail({ from: SPARK, inReplyTo: invites[SPARK]!.messageId, text: `${QUOTE_TEXT}\n(unsure)` }));
  await h.send(vendorEmail({ from: COOLAIR, inReplyTo: invites[COOLAIR]!.messageId, text: 'We will send our price tomorrow, sorry for the delay.' }));
  await h.drain();
  const all = await messages();
  assert.deepEqual(all.map((m) => m.status), ['needs_review', 'needs_review', 'needs_review']);
  assert.ok(all[0]!.review_reasons.includes('amount_not_in_text'), all[0]!.review_reasons.join());
  assert.ok(all[1]!.review_reasons.includes('low_kind_confidence'), all[1]!.review_reasons.join());
  assert.ok(all[2]!.review_reasons.includes('missing_total'), all[2]!.review_reasons.join());
  assert.deepEqual(await quotes(), []);
});

test('a scanned PDF, a locked PDF, two PDFs, a Word file and an empty email each end in one status, and every email has one message (AC-7)', async () => {
  const { invites } = await openRfq();
  const llm = new FakeLlmProvider([quote()]);
  const h = harness(llm);
  const thread = invites[BUDI]!.messageId;
  const scan = buildPdf([{ rects: [{ x: 50, y: 300, width: 400, height: 300 }] }]);
  const locked = linesToPdf(['Total USD 450.00 including GST'], { encrypted: true });
  const one = linesToPdf(['Quote one', 'Total USD 450.00 including GST']);
  const two = linesToPdf(['Quote two', 'Total USD 520.00 including GST']);
  await h.send(vendorEmail({ inReplyTo: thread, text: 'Attached.', attachments: [attachment(scan, 'scan.pdf')] }));
  await h.send(vendorEmail({ inReplyTo: thread, text: 'Attached.', attachments: [attachment(locked, 'locked.pdf')] }));
  await h.send(vendorEmail({ inReplyTo: thread, text: 'Two options attached.', attachments: [attachment(one, 'one.pdf'), attachment(two, 'two.pdf')] }));
  await h.send(vendorEmail({ inReplyTo: thread, text: 'Our quote is attached.', attachments: [attachment(Buffer.from('word'), 'quote.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')] }));
  await h.send(vendorEmail({ inReplyTo: thread, text: null, subject: null }));
  await h.drain();
  const all = await messages();
  assert.equal(all.length, 5);
  assert.ok(all.every((m) => m.status === 'needs_review'), JSON.stringify(all));
  assert.deepEqual(all.map((m) => m.review_reasons[0]), ['unreadable', 'unreadable', 'multiple_documents', 'unread_attachment', 'unreadable']);
  assert.equal(llm.requests.length, 1, 'only the Word email reaches the model: its body is readable');
  assert.deepEqual(await unreconciledEmails(db, TENANT), { events: 5, messages: 5 });
});

test('a quote received after the deadline is recorded and marked late', async () => {
  const { rfqId, invites } = await openRfq();
  await db.query(`UPDATE s4_rfqs SET deadline_at = now() - interval '1 hour' WHERE id = $1`, [rfqId]);
  const h = harness();
  await h.send(vendorEmail({ inReplyTo: invites[BUDI]!.messageId }));
  await h.drain();
  const [message] = await messages();
  assert.equal(message!.status, 'recorded');
  assert.equal(message!.is_late, true);
  assert.equal((await quotes())[0]!.is_late, true);
});

test('model down: RETRY_SCHEDULED, then the DLQ, then a replay records the quote', async () => {
  const { invites } = await openRfq();
  const down = harness(new FakeLlmProvider([], new TransientError('llm unavailable (simulated)')));
  await down.send(vendorEmail({ inReplyTo: invites[BUDI]!.messageId }));
  await down.drain();
  assert.deepEqual((await messageRuns()).map((r) => r.status), ['RETRY_SCHEDULED']);
  for (let i = 0; i < 6; i += 1) {
    await db.query(`UPDATE workflow_runs SET next_retry_at = now() - interval '1 second' WHERE tenant_id = $1 AND status = 'RETRY_SCHEDULED'`, [TENANT]);
    await down.drain();
  }
  const [run] = await messageRuns();
  assert.equal(run!.status, 'FAILED_TERMINAL');
  assert.equal((await messages())[0]!.status, 'received', 'still visible: the DLQ holds it');
  await replayDlq(db, { target: run!.id, actor: 'ops' });
  await harness().drain();
  assert.deepEqual((await messageRuns()).map((r) => r.status), ['COMPLETED']);
  assert.equal((await quotes()).length, 1);
});

test('a missing S2 vendor view is a permanent failure in the DLQ, never "unknown vendor"', async () => {
  const { invites } = await openRfq();
  const h = harness();
  await h.send(vendorEmail({ inReplyTo: invites[BUDI]!.messageId }));
  await db.query('ALTER VIEW s2_vendor_lookup_v1 RENAME TO s2_vendor_lookup_v1_hidden');
  try {
    await h.drain();
  } finally {
    await db.query('ALTER VIEW s2_vendor_lookup_v1_hidden RENAME TO s2_vendor_lookup_v1');
  }
  const [run] = await messageRuns();
  assert.equal(run!.status, 'FAILED_TERMINAL');
  const dlq = await db.query<{ failure_class: string; reason: string }>('SELECT failure_class, reason FROM dlq_items WHERE run_id = $1', [run!.id]);
  assert.equal(dlq[0]!.failure_class, 'permanent');
  assert.match(dlq[0]!.reason, /s2_vendor_lookup_v1 is missing/);
  assert.equal((await messages())[0]!.status, 'received');
  assert.equal(h.llm.requests.length, 0);
});

test('two emails from one vendor: one active quote; the second goes to a person as revised_quote, and two recordings at once keep one', async () => {
  const { invites } = await openRfq();
  const h = harness();
  await h.send(vendorEmail({ inReplyTo: invites[BUDI]!.messageId }));
  await h.send(vendorEmail({ inReplyTo: invites[BUDI]!.messageId, text: 'Sorry, corrected: USD 450.00 including GST.' }));
  await h.drain();
  const all = await messages();
  assert.deepEqual(all.map((m) => m.status), ['recorded', 'needs_review']);
  assert.deepEqual(all[1]!.review_reasons, ['revised_quote']);
  assert.equal((await quotes()).filter((q) => q.status === 'active').length, 1);

  // The unique index is the last line: two system recordings of one invitation at the same moment.
  const values = {
    totalMinor: 30_000, totalAsWritten: '300.00', currency: 'USD', currencyAssumed: false, subtotalMinor: null, taxMinor: null, taxStatus: 'included' as const,
    availableFrom: null, availableFromAsWritten: null, validUntil: null, validUntilAsWritten: null, isConditional: false, conditionAsWritten: null, isLate: false,
  };
  await h.send(vendorEmail({ from: SPARK, text: 'one' }));
  await h.send(vendorEmail({ from: SPARK, text: 'two' }));
  const [a, b] = (await messages()).slice(2);
  await db.query(`UPDATE s4_messages SET rfq_vendor_id = $1 WHERE id = ANY($2::text[])`, [invites[SPARK]!.id, [a!.id, b!.id]]);
  const results = await Promise.all([a!, b!].map((m) => recordQuote(db, { tenantId: TENANT, messageId: m.id, rfqVendorId: invites[SPARK]!.id, values, totalSource: 'model', recordedBy: null, overriddenChecks: [] })));
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.deepEqual(results.filter((r) => !r.ok).map((r) => !r.ok && r.reason), ['revised_quote']);
});

test('decisions: approve records with the failed checks named, edit with a typed total, a second quote replaces the first, and every reject reason ends the message (design §9)', async () => {
  const { invites } = await openRfq();
  const llm = new FakeLlmProvider((request: LlmRequest) => (request.user.includes('no total') ? quote({ total_as_written: null }) : quote()));
  const h = harness(llm);
  // Address only: Coolair's second address with no code and no thread.
  await h.send(vendorEmail({ from: COOLAIR }));
  // No total written: a person types it.
  await h.send(vendorEmail({ from: SPARK, inReplyTo: invites[SPARK]!.messageId, text: 'Price is in the attached flyer, no total written here.' }));
  await h.drain();
  const [approveTask, editTask] = await openTasks();
  await decideTask(db, { tenantId: TENANT, taskId: approveTask!.id, decision: 'approve', decidedBy: 'Sari (tok_sari)' });
  await decideTask(db, { tenantId: TENANT, taskId: editTask!.id, decision: 'edit', payload: { total_minor: 61_000, tax_status: 'excluded' }, decidedBy: 'Sari (tok_sari)' });
  await h.drain();
  const [coolair, spark] = await messages();
  assert.equal(coolair!.status, 'recorded');
  assert.equal(spark!.status, 'recorded');
  const overridden = await db.query<{ overridden_checks: string[]; decided_by: string }>('SELECT overridden_checks, decided_by FROM s4_messages WHERE id = $1', [coolair!.id]);
  assert.deepEqual(overridden[0]!.overridden_checks, ['vendor_identified']);
  const recorded = await quotes();
  assert.deepEqual(recorded.map((q) => [q.total_source, Number(q.total_minor)]), [['model', 45_000], ['human', 61_000]]);

  // A revised quote from Spark, accepted by a person: the first is superseded in the same transaction.
  await h.send(vendorEmail({ from: SPARK, inReplyTo: invites[SPARK]!.messageId, text: 'Revised: USD 450.00 including GST.' }));
  await h.drain();
  const [revised] = await openTasks();
  await decideTask(db, { tenantId: TENANT, taskId: revised!.id, decision: 'approve', decidedBy: 'Sari (tok_sari)' });
  await h.drain();
  const sparkQuotes = (await quotes()).filter((q) => q.rfq_vendor_id === invites[SPARK]!.id);
  assert.deepEqual(sparkQuotes.map((q) => q.status), ['superseded', 'active']);

  // Every reject reason.
  const reasons = ['vendor_declined', 'vendor_question', 'po_answer', 'late_quote', 'not_related'] as const;
  for (const reason of reasons) await h.send(vendorEmail({ from: 'stranger@unknown.example', text: `About ${reason}, nothing to record here.` }));
  await h.drain();
  const tasks = await openTasks();
  assert.equal(tasks.length, reasons.length);
  for (const [index, reason] of reasons.entries()) {
    const payload = reason === 'vendor_declined' ? { reason_code: reason, rfq_vendor_id: invites[BUDI]!.id } : { reason_code: reason, note: 'checked by phone' };
    await decideTask(db, { tenantId: TENANT, taskId: tasks[index]!.id, decision: 'reject', payload, decidedBy: 'Sari (tok_sari)' });
  }
  await h.drain();
  const ended = (await messages()).slice(-reasons.length);
  assert.deepEqual(ended.map((m) => m.status), ['handled', 'handled', 'handled', 'handled', 'dismissed']);
  const [budi] = await db.query<{ status: string }>('SELECT status FROM s4_rfq_vendors WHERE id = $1', [invites[BUDI]!.id]);
  assert.equal(budi!.status, 'declined');
  assert.deepEqual(await unreconciledEmails(db, TENANT), { events: 8, messages: 8 });
});

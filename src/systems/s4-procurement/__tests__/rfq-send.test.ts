import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { FakeMailSender, type MailSender, type OutboundMail } from '../../../platform/adapters/email/smtp-sender.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { runOnce } from '../../../platform/orchestration/worker.ts';
import { pipelinesOf } from '../../../platform/system-module.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';
import { TransientError } from '../../../shared/errors.ts';
import { SYSTEMS } from '../../registry.ts';
import { loadS4Config } from '../domain/config.ts';
import { ownAddresses } from '../state/own-addresses.ts';
import { requestEmail } from '../state/requests.ts';
import { createRfqDraft, extendDeadline, sendRfq } from '../state/rfqs.ts';
import { S4_ADDRESS, addOpenWorkOrder, changeWorkOrder, s4TestConfig, seedS4 } from './harness.ts';

const TENANT = 'tnt_s4send';
const OTHER = 'tnt_s4other';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});

afterEach(async () => {
  await db.close();
});

const VENDORS = [
  { name: 'Budi Plumbing Services', email: 'quotes@budiplumbing.example' },
  { name: 'Spark Electrical Pty Ltd', email: 'quotes@spark.example' },
  { name: 'Coolair HVAC', email: 'quotes@coolair.example' },
];

async function vendorIds(tenantId: string): Promise<Record<string, string>> {
  const rows = await db.query<{ vendor_id: string; name: string }>('SELECT vendor_id, name FROM s2_vendor_lookup_v1 WHERE tenant_id = $1', [tenantId]);
  return Object.fromEntries(rows.map((r) => [r.name, r.vendor_id]));
}

async function draft(tenantId: string, options: { count?: number; propertyId?: string | null; workOrderId?: string } = {}): Promise<{ rfqId: string; code: string; workOrderId: string }> {
  const ids = await vendorIds(tenantId);
  const workOrderId = options.workOrderId ?? (await addOpenWorkOrder(db, tenantId, { propertyId: options.propertyId ?? null })).workOrderId;
  const result = await createRfqDraft(db, {
    tenantId,
    workOrderId,
    scope: 'Replace the kitchen mixer tap cartridge; the tap drips under the sink.',
    vendors: VENDORS.slice(0, options.count ?? 3).map((v) => ({ vendorId: ids[v.name]!, email: v.email })),
    actor: 'Sari (tok_sari)',
    ownAddresses: await ownAddresses(db, ['maintenance@example.com']),
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return { ...(result as { rfqId: string; code: string }), workOrderId };
}

async function drain(mail: MailSender, tenantId = TENANT): Promise<void> {
  const config = s4TestConfig(tenantId);
  for (let round = 0; round < 10; round += 1) {
    const outcomes = await runOnce({ db, config, llm: new FakeLlmProvider([]), mail }, pipelinesOf(SYSTEMS), { limit: 50 });
    if (outcomes.length === 0) return;
  }
  throw new Error('pipeline did not settle');
}

async function send(rfqId: string, hours = 72, tenantId = TENANT) {
  return sendRfq(db, { tenantId, rfqId, deadlineHours: hours, actor: 'Sari (tok_sari)', config: await loadS4Config(db, tenantId) });
}

async function runsOf(type: string): Promise<{ id: string; status: string; resume_at: Date | null }[]> {
  return db.query(`SELECT r.id, r.status, r.resume_at FROM workflow_runs r JOIN events e ON e.id = r.event_id WHERE e.type = $1 ORDER BY r.created_at`, [type]);
}

async function wakeReminders(): Promise<void> {
  await db.query(`UPDATE workflow_runs SET resume_at = now() - interval '1 second' WHERE resume_at IS NOT NULL AND status = 'RECEIVED'`);
}

/** A reply from a vendor that is still waiting in the review queue (design §4.1 condition 5). */
async function queuedMessageFor(tenantId: string, rfqVendorId: string): Promise<void> {
  const eventId = newId('evt');
  const runId = newId('run');
  await db.query(`INSERT INTO events (id, tenant_id, source, type, external_id, payload) VALUES ($1,$2,'email','procurement.message.received',$3,'{}')`, [eventId, tenantId, `${eventId}#procurement`]);
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, event_id, status) VALUES ($1,$2,'s4-procurement',$3,'NEEDS_HUMAN')`, [runId, tenantId, eventId]);
  await db.query(
    `INSERT INTO s4_messages (id, tenant_id, run_id, event_id, source_external_id, from_address, rfq_vendor_id, rfq_vendor_source, status, received_at, processed_at)
     VALUES ($1,$2,$3,$4,$5,'someone@else.example',$6,'address','needs_review',now(),now())`,
    [newId('s4msg'), tenantId, runId, eventId, `${eventId}#procurement`, rfqVendorId],
  );
}

test('draft: the scope may not carry tenant data, vendors must be active S2 addresses, one request per work order (design §2, AC-8)', async () => {
  const { propertyId } = await seedS4(db, TENANT);
  const ids = await vendorIds(TENANT);
  const own = await ownAddresses(db, ['maintenance@example.com']);
  const { workOrderId } = await addOpenWorkOrder(db, TENANT, { propertyId });
  const base = { tenantId: TENANT, workOrderId, actor: 'Sari (tok_sari)', ownAddresses: own, vendors: [{ vendorId: ids['Budi Plumbing Services']!, email: 'quotes@budiplumbing.example' }] };
  const scope = 'Replace the kitchen mixer tap cartridge under the sink.';
  const phone = await createRfqDraft(db, { ...base, scope: `${scope} Call Jane on 0412 345 678.` });
  assert.equal(phone.ok === false && phone.code, 'invalid_scope');
  const email = await createRfqDraft(db, { ...base, scope: `${scope} Tenant: jane.doe@example.com` });
  assert.equal(email.ok === false && email.code, 'invalid_scope');
  const notS2 = await createRfqDraft(db, { ...base, scope, vendors: [{ vendorId: ids['Budi Plumbing Services']!, email: 'someone@else.example' }] });
  assert.equal(notS2.ok === false && notS2.code, 'invalid_vendors');
  const twice = await createRfqDraft(db, { ...base, scope, vendors: [base.vendors[0]!, base.vendors[0]!] });
  assert.equal(twice.ok === false && twice.code, 'invalid_vendors');
  const four = await createRfqDraft(db, { ...base, scope, vendors: [...Object.values(ids)].slice(0, 4).map((vendorId) => ({ vendorId, email: 'x@y.example' })) });
  assert.equal(four.ok === false && four.code, 'invalid_vendors');
  const first = await createRfqDraft(db, { ...base, scope });
  assert.equal(first.ok, true);
  const second = await createRfqDraft(db, { ...base, scope });
  assert.equal(second.ok === false && second.code, 'rfq_exists');
  const { workOrderId: emergency } = await addOpenWorkOrder(db, TENANT, { urgency: 'emergency' });
  const refused = await createRfqDraft(db, { ...base, workOrderId: emergency, scope });
  assert.equal(refused.ok === false && refused.code, 'emergency');
  const [rfq] = await db.query<{ reference_code: string; property_snapshot: { unit_reference: string } }>('SELECT reference_code, property_snapshot FROM s4_rfqs WHERE tenant_id = $1', [TENANT]);
  assert.match(rfq!.reference_code, /^RFQ-\d{4}-0001$/);
  assert.equal(rfq!.property_snapshot.unit_reference, '4B');
});

test('send button pressed 5 times: one run, three emails, one recipient each, no tenant data (AC-2, AC-8)', async () => {
  const { propertyId } = await seedS4(db, TENANT, { fromAlias: true });
  const { rfqId, code } = await draft(TENANT, { propertyId });
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => send(rfqId)));
  assert.equal(results.filter((r) => r.ok && !r.alreadyOpen).length, 1);
  assert.equal((await runsOf('procurement.email.requested')).length, 1);
  const mail = new FakeMailSender();
  await drain(mail);
  assert.equal(mail.sent.length, 3);
  assert.deepEqual(mail.sent.map((m) => m.subject).sort(), ['A', 'B', 'C'].map((s) => `[${code}-${s}] Request for quote`));
  for (const sent of mail.sent) {
    assert.equal(typeof sent.to, 'string');
    assert.ok(!sent.to.includes(','), 'one recipient per email');
    assert.equal(sent.from, S4_ADDRESS);
    assert.equal(sent.replyTo, S4_ADDRESS);
    assert.ok(sent.text.includes(S4_ADDRESS), 'the reply address is written in the body');
    assert.doesNotMatch(sent.text, /0412|Jane|unit 4B/);
    assert.match(sent.text, /Harbour View Apartments, 12 Harbour Street, Sydney/);
    for (const other of VENDORS) if (other.email !== sent.to) assert.ok(!sent.text.includes(other.name), 'no other vendor named');
  }
  const invitations = await db.query<{ status: string }>('SELECT status FROM s4_rfq_vendors WHERE rfq_id = $1', [rfqId]);
  assert.deepEqual(invitations.map((i) => i.status), ['sent', 'sent', 'sent']);
  const events = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM s4_events WHERE rfq_id = $1 AND event_type = 'email_sent'`, [rfqId]);
  assert.equal(events[0]!.n, 3);
  const requested = await db.query<{ requested_by: string }>(`SELECT DISTINCT requested_by FROM s4_notifications WHERE tenant_id = $1`, [TENANT]);
  assert.deepEqual(requested.map((r) => r.requested_by), ['Sari (tok_sari)']);
  const again = await send(rfqId);
  assert.equal(again.ok && again.alreadyOpen, true);
});

class FlakySender implements MailSender {
  readonly sent: OutboundMail[] = [];
  calls = 0;
  private readonly failOnCall: number;
  constructor(failOnCall: number) {
    this.failOnCall = failOnCall;
  }
  async send(mail: OutboundMail) {
    this.calls += 1;
    if (this.calls === this.failOnCall) throw new TransientError('smtp connection reset (simulated)');
    this.sent.push(mail);
    return { providerMessageId: mail.messageId };
  }
  close(): void {}
}

test('the second email fails: the retry sends only the second and third (design §8)', async () => {
  await seedS4(db, TENANT);
  const { rfqId } = await draft(TENANT);
  await send(rfqId);
  const mail = new FlakySender(2);
  await drain(mail);
  assert.equal(mail.sent.length, 1);
  assert.equal((await runsOf('procurement.email.requested'))[0]!.status, 'RETRY_SCHEDULED');
  await db.query(`UPDATE workflow_runs SET next_retry_at = now() - interval '1 second' WHERE status = 'RETRY_SCHEDULED'`);
  await drain(mail);
  assert.equal(mail.sent.length, 3);
  assert.equal(new Set(mail.sent.map((m) => m.to)).size, 3, 'nobody got two invitations');
  assert.equal((await runsOf('procurement.email.requested'))[0]!.status, 'COMPLETED');
});

test('a worker that died after the email was sent: no second email, the bookkeeping is completed once (design §8, S3 finding 2)', async () => {
  await seedS4(db, TENANT);
  const { rfqId } = await draft(TENANT);
  await send(rfqId);
  const [first, second] = await db.query<{ id: string; vendor_email: string }>('SELECT id, vendor_email FROM s4_rfq_vendors WHERE rfq_id = $1 ORDER BY suffix', [rfqId]);
  // Vendor A: the earlier attempt reached SMTP and marked the row sent, then the worker died.
  await db.query(
    `INSERT INTO s4_notifications (id, tenant_id, owner_id, rfq_vendor_id, template_key, requested_by, to_ref, status, provider_message_id, sent_at)
     VALUES ('s4ntf_a', $1, $2, $2, 'rfq_invite', 'Sari (tok_sari)', $3, 'sent', 's4ntf_a@example.com', now())`,
    [TENANT, first!.id, first!.vendor_email],
  );
  // Vendor B: the earlier attempt only reserved the row.
  await db.query(
    `INSERT INTO s4_notifications (id, tenant_id, owner_id, rfq_vendor_id, template_key, requested_by, to_ref, status)
     VALUES ('s4ntf_b', $1, $2, $2, 'rfq_invite', 'Sari (tok_sari)', $3, 'queued')`,
    [TENANT, second!.id, second!.vendor_email],
  );
  const mail = new FakeMailSender();
  await drain(mail);
  assert.deepEqual(mail.sent.map((m) => m.to).sort(), VENDORS.slice(1).map((v) => v.email).sort());
  const statuses = await db.query<{ status: string }>('SELECT status FROM s4_rfq_vendors WHERE rfq_id = $1 ORDER BY suffix', [rfqId]);
  assert.deepEqual(statuses.map((s) => s.status), ['sent', 'sent', 'sent']);
  const events = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM s4_events WHERE rfq_id = $1 AND event_type = 'email_sent'`, [rfqId]);
  assert.equal(events[0]!.n, 3);
});

test('a recipient the server refuses: undeliverable on the timeline, no retry (design §8, S3 finding 1)', async () => {
  await seedS4(db, TENANT);
  const { rfqId } = await draft(TENANT, { count: 1 });
  await send(rfqId);
  await drain(new FakeMailSender('undeliverable'));
  assert.equal((await runsOf('procurement.email.requested'))[0]!.status, 'COMPLETED');
  const [invitation] = await db.query<{ status: string }>('SELECT status FROM s4_rfq_vendors WHERE rfq_id = $1', [rfqId]);
  assert.equal(invitation!.status, 'undeliverable');
  const events = await db.query<{ event_type: string }>(`SELECT event_type FROM s4_events WHERE rfq_id = $1 AND event_type LIKE 'email_%'`, [rfqId]);
  assert.deepEqual(events.map((e) => e.event_type), ['email_undeliverable']);
  // A second request for the same invitations (as a replayed event would be) finds the row final.
  await requestEmail(db, TENANT, `${rfqId}#send-again`, { template: 'rfq_invite', rfq_id: rfqId, requested_by: 'Sari (tok_sari)' });
  const mail = new FakeMailSender();
  await drain(mail);
  assert.equal(mail.sent.length, 0, 'an undeliverable row is never sent again');
  assert.equal((await runsOf('procurement.email.requested'))[1]!.status, 'COMPLETED');
});

test('a request cancelled before the run: no email; S1 changed before the button: refused (AC-9)', async () => {
  await seedS4(db, TENANT);
  const { rfqId } = await draft(TENANT);
  await send(rfqId);
  await db.query(`UPDATE s4_rfqs SET status = 'cancelled', cancelled_at = now(), cancelled_by = 'Sari (tok_sari)', cancel_reason = 'test' WHERE id = $1`, [rfqId]);
  const mail = new FakeMailSender();
  await drain(mail);
  assert.equal(mail.sent.length, 0);
  assert.equal((await runsOf('procurement.email.requested'))[0]!.status, 'COMPLETED');

  const second = await draft(TENANT);
  await changeWorkOrder(db, second.workOrderId, { assignee: 'Some Plumber', requestStatus: 'assigned' });
  const refused = await send(second.rfqId);
  assert.equal(refused.ok === false && refused.code, 'work_order_changed');
  const [row] = await db.query<{ status: string }>('SELECT status FROM s4_rfqs WHERE id = $1', [second.rfqId]);
  assert.equal(row!.status, 'draft');
});

test('reminders: once, only to vendors who have not answered, never twice after extensions (design §4.1, AC-6)', async () => {
  await seedS4(db, TENANT);
  const { rfqId } = await draft(TENANT);
  await send(rfqId, 72);
  const [reminderRun] = await runsOf('procurement.reminder.due');
  const [rfq] = await db.query<{ deadline_at: Date }>('SELECT deadline_at FROM s4_rfqs WHERE id = $1', [rfqId]);
  assert.equal(reminderRun!.resume_at!.getTime(), rfq!.deadline_at.getTime() - 24 * 3_600_000);
  const mail = new FakeMailSender();
  await drain(mail);
  assert.equal(mail.sent.length, 3, 'the reminder sleeps');
  const [a, b, c] = await db.query<{ id: string; vendor_email: string; code: string }>('SELECT id, vendor_email, code FROM s4_rfq_vendors WHERE rfq_id = $1 ORDER BY suffix', [rfqId]);
  await queuedMessageFor(TENANT, b!.id);
  await db.query(`UPDATE s4_rfq_vendors SET status = 'declined' WHERE id = $1`, [c!.id]);
  await wakeReminders();
  await drain(mail);
  const reminders = mail.sent.filter((m) => /reminder/i.test(m.subject));
  assert.deepEqual(reminders.map((m) => m.to), [a!.vendor_email]);
  assert.equal(reminders[0]!.inReplyTo, `<${(await db.query<{ provider_message_id: string }>(`SELECT provider_message_id FROM s4_notifications WHERE rfq_vendor_id = $1 AND template_key = 'rfq_invite'`, [a!.id]))[0]!.provider_message_id}>`);
  const skipped = await db.query<{ reason: string }>(`SELECT reason FROM s4_events WHERE rfq_id = $1 AND event_type = 'reminder_skipped' ORDER BY reason`, [rfqId]);
  assert.deepEqual(skipped.map((s) => s.reason), ['already_answered', 'already_answered']);

  const config = await loadS4Config(db, TENANT);
  for (const hours of [96, 120]) {
    const extended = await extendDeadline(db, { tenantId: TENANT, rfqId, hours, actor: 'Sari (tok_sari)', config });
    assert.equal(extended.ok, true);
  }
  await wakeReminders();
  await drain(mail);
  assert.equal(mail.sent.filter((m) => /reminder/i.test(m.subject)).length, 1, 'two extensions, still one reminder');
  const reasons = await db.query<{ reason: string }>(`SELECT DISTINCT reason FROM s4_events WHERE rfq_id = $1 AND event_type = 'reminder_skipped'`, [rfqId]);
  assert.ok(reasons.some((r) => r.reason === 'deadline_changed'));
  assert.ok(reasons.some((r) => r.reason === 'already_reminded'));
});

test('reminders: none for a 24-hour deadline; a laptop off past the deadline skips it', async () => {
  await seedS4(db, TENANT);
  const short = await draft(TENANT);
  await send(short.rfqId, 24);
  assert.equal((await runsOf('procurement.reminder.due')).length, 0);
  const [skip] = await db.query<{ reason: string }>(`SELECT reason FROM s4_events WHERE rfq_id = $1 AND event_type = 'reminder_skipped'`, [short.rfqId]);
  assert.equal(skip!.reason, 'no_time_before_deadline');

  const late = await draft(TENANT);
  await send(late.rfqId, 72);
  const past = new Date(Date.now() - 3_600_000);
  await db.query(`UPDATE s4_rfqs SET deadline_at = $2 WHERE id = $1`, [late.rfqId, past]);
  await db.query(`UPDATE events SET payload = jsonb_set(payload, '{deadline_at}', to_jsonb($2::text)) WHERE type = 'procurement.reminder.due' AND payload->>'rfq_id' = $1`, [late.rfqId, past.toISOString()]);
  await wakeReminders();
  const mail = new FakeMailSender();
  await drain(mail);
  assert.equal(mail.sent.filter((m) => /reminder/i.test(m.subject)).length, 0);
  const [reason] = await db.query<{ reason: string }>(`SELECT reason FROM s4_events WHERE rfq_id = $1 AND event_type = 'reminder_skipped'`, [late.rfqId]);
  assert.equal(reason!.reason, 'deadline_passed');
});

test('tenant isolation: another tenant cannot send or see a request', async () => {
  await seedS4(db, TENANT);
  await seedS4(db, OTHER, { s1Address: 'other@example.com', s2Address: 'other+invoices@example.com', s4Address: 'other+procurement@example.com' });
  const { rfqId } = await draft(TENANT);
  const refused = await sendRfq(db, { tenantId: OTHER, rfqId, deadlineHours: 72, actor: 'Rudi (tok_rudi)', config: await loadS4Config(db, OTHER) });
  assert.equal(refused.ok === false && refused.code, 'not_found');
  const ids = await vendorIds(OTHER);
  const crossVendor = await createRfqDraft(db, {
    tenantId: TENANT,
    workOrderId: (await addOpenWorkOrder(db, TENANT)).workOrderId,
    scope: 'Replace the kitchen mixer tap cartridge under the sink.',
    vendors: [{ vendorId: ids['Budi Plumbing Services']!, email: 'quotes@budiplumbing.example' }],
    actor: 'Sari (tok_sari)',
    ownAddresses: [],
  });
  assert.equal(crossVendor.ok === false && crossVendor.code, 'invalid_vendors', "another tenant's vendor id is unknown here");
});

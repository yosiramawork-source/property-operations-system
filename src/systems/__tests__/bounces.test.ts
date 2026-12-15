import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { parseEml } from '../../platform/adapters/email/normalize.ts';
import { isSettled, routeEmail, type RouteOutcome } from '../../platform/adapters/email/router.ts';
import { bounceEml, type Bounce } from '../../platform/adapters/email/__tests__/dsn.ts';
import type { Config } from '../../platform/config.ts';
import { FakeLlmProvider } from '../../platform/llm/types.ts';
import { resetDb, testDb } from '../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../platform/state/db.ts';
import { bounceTargetsOf, emailHandlersOf } from '../../platform/system-module.ts';
import { seedTenant } from '../../platform/state/__tests__/test-db.ts';
import { SYSTEMS } from '../registry.ts';
import { checkS1Alerts } from '../s1-maintenance/alerts.ts';
import { harness as s1Harness, loadEmail, seedProperty, testConfig } from '../s1-maintenance/__tests__/harness.ts';
import { ingestS1Email } from '../s1-maintenance/steps/ingest-email.ts';
import { checkS3Alerts } from '../s3-leasing/alerts.ts';
import { extractionJson as leasingJson, leasingEmail, s3Harness, s3TestConfig, seedS3 } from '../s3-leasing/__tests__/harness.ts';
import { checkS4Alerts } from '../s4-procurement/alerts.ts';
import { loadS4Config } from '../s4-procurement/domain/config.ts';
import { approvePo, cancelPo, currentListVersion, selectQuote, type Actor } from '../s4-procurement/state/orders.ts';
import { BUDI, SPARK, copyingModel, flow, openRfq, quoteText, vendorEmail } from '../s4-procurement/__tests__/flow.ts';
import { s4TestConfig } from '../s4-procurement/__tests__/harness.ts';

/**
 * ADR-0019, through the real parser, the real router and the registered
 * systems: a raw bounce finds the email it is about, corrects its status and
 * reaches the timeline and the alert of the system that sent it.
 */

let db: Db;
beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});
afterEach(async () => {
  await db.close();
});

async function bounce(config: Config, input: Bounce): Promise<RouteOutcome> {
  const outcome = await routeEmail({ db, config }, await parseEml(bounceEml(input)), emailHandlersOf(SYSTEMS), bounceTargetsOf(SYSTEMS));
  assert.equal(isSettled(outcome), true, 'a bounce is never offered again');
  return outcome;
}
const kindOf = (outcome: RouteOutcome): string | undefined => (outcome.kind === 'skipped' ? outcome.bounce?.kind : undefined);
const whyOf = (outcome: RouteOutcome): string | undefined => (outcome.kind === 'skipped' && outcome.bounce?.kind === 'unmatched' ? outcome.bounce.why : undefined);

const S1_TENANT = 'tnt_test';

/** One S1 request that was answered and reported to the coordinator. */
async function s1Request(): Promise<{ config: Config; requestId: string; reference: string; emails: { template_key: string; to_ref: string; provider_message_id: string }[] }> {
  await seedTenant(db, { id: S1_TENANT });
  await seedProperty(db, S1_TENANT, { id: 's1prp_hva', label: 'Harbour View Apartments', unit: '4B', address: '12 Harbour Street' });
  const config = testConfig();
  const h = s1Harness(db, config);
  const outcome = await routeEmail({ db, config }, await loadEmail('01-plain.eml'), { 's1-maintenance': ingestS1Email });
  assert.equal(outcome.kind, 'routed');
  await h.drain();
  const [request] = await db.query<{ id: string; reference_code: string }>('SELECT id, reference_code FROM s1_requests');
  const emails = await db.query<{ template_key: string; to_ref: string; provider_message_id: string }>(`SELECT template_key, to_ref, provider_message_id FROM s1_notifications WHERE status = 'sent' ORDER BY template_key`);
  assert.deepEqual(emails.map((e) => e.template_key), ['coordinator_alert', 'request_ack']);
  return { config, requestId: request!.id, reference: request!.reference_code, emails };
}

test('bounce S1: the reply to a tenant is marked undeliverable once, the timeline and the warning say so', async () => {
  const { config, requestId, reference, emails } = await s1Request();
  const ack = emails.find((e) => e.template_key === 'request_ack')!;
  assert.deepEqual(await checkS1Alerts(db, new Date()), []);

  assert.equal(kindOf(await bounce(config, { messageId: ack.provider_message_id, recipient: ack.to_ref })), 'recorded');
  assert.equal(kindOf(await bounce(config, { messageId: ack.provider_message_id, recipient: ack.to_ref })), 'already_recorded', 'the same bounce twice changes nothing');

  const rows = await db.query<{ template_key: string; status: string; error: string | null; provider_message_id: string }>('SELECT template_key, status, error, provider_message_id FROM s1_notifications ORDER BY template_key');
  assert.deepEqual(rows.map((r) => [r.template_key, r.status]), [['coordinator_alert', 'sent'], ['request_ack', 'undeliverable']]);
  assert.match(rows[1]!.error!, /^bounced 5\.1\.1 smtp; 550-5\.1\.1/);
  assert.equal(rows[1]!.provider_message_id, ack.provider_message_id, 'the Message-ID stays, so a later answer is still threaded');

  const events = await db.query<{ event_type: string; payload: { template: string } }>(`SELECT event_type, payload FROM s1_request_events WHERE request_id = $1 AND reason = 'email_bounced'`, [requestId]);
  assert.deepEqual(events.map((e) => [e.event_type, e.payload.template]), [['note_added', 'request_ack']]);
  const [request] = await db.query<{ first_response_at: Date | null; status: string }>('SELECT first_response_at, status FROM s1_requests');
  assert.ok(request!.first_response_at, 'when we answered does not change');
  assert.equal((await db.query('SELECT 1 FROM workflow_runs')).length, 1, 'a bounce starts no work');

  const alerts = await checkS1Alerts(db, new Date());
  assert.deepEqual(alerts.map((a) => [a.code, a.severity]), [['s1_reporter_unreachable', 'warn']]);
  assert.match(alerts[0]!.detail, new RegExp(reference));
  await db.query(`UPDATE s1_requests SET status = 'assigned' WHERE id = $1`, [requestId]);
  assert.deepEqual(await checkS1Alerts(db, new Date()), [], 'a person has taken the request over');
});

test('bounce S1: an email to the office that did not arrive is critical, for 24 hours from the bounce', async () => {
  const { config, emails } = await s1Request();
  const office = emails.find((e) => e.template_key === 'coordinator_alert')!;
  // The server kept trying for two days before it gave up.
  await db.query(`UPDATE s1_notifications SET created_at = now() - interval '48 hours', sent_at = now() - interval '48 hours'`);
  assert.equal(kindOf(await bounce(config, { style: 'postfix', messageId: office.provider_message_id, recipient: office.to_ref })), 'recorded');
  const now = Date.now();
  assert.deepEqual((await checkS1Alerts(db, new Date(now))).map((a) => [a.code, a.severity]), [['s1_office_unreachable', 'critical']]);
  assert.deepEqual(await checkS1Alerts(db, new Date(now + 25 * 3_600_000)), []);
});

test('bounce: "still trying", another recipient, an unknown email and an unreadable report change nothing', async () => {
  const { config, emails } = await s1Request();
  const ack = emails.find((e) => e.template_key === 'request_ack')!;
  assert.equal(kindOf(await bounce(config, { messageId: ack.provider_message_id, recipient: ack.to_ref, action: 'delayed' })), 'not_final');
  assert.equal(whyOf(await bounce(config, { messageId: ack.provider_message_id, recipient: 'someone.else@example.org' })), 'other_recipient');
  assert.equal(whyOf(await bounce(config, { messageId: 's1ntf_unknown@example.com', recipient: ack.to_ref })), 'unknown_message_id');
  // The bounced email is not ours, but an earlier one in the thread is: that one did arrive.
  assert.equal(whyOf(await bounce(config, { style: 'exchange', messageId: 'reply.9@example.org', recipient: ack.to_ref, earlier: [ack.provider_message_id] })), 'unknown_message_id');
  const noReport = await parseEml(Buffer.from(`From: mailer-daemon@mx.example.net\r\nTo: maintenance@example.com\r\nSubject: failure\r\nMessage-ID: <x@mx>\r\nIn-Reply-To: <${ack.provider_message_id}>\r\n\r\nIt did not work.`));
  assert.equal(whyOf(await routeEmail({ db, config }, noReport, emailHandlersOf(SYSTEMS), bounceTargetsOf(SYSTEMS))), 'no_report');

  const statuses = await db.query<{ status: string }>('SELECT DISTINCT status FROM s1_notifications');
  assert.deepEqual(statuses.map((r) => r.status), ['sent']);
  assert.equal((await db.query(`SELECT 1 FROM s1_request_events WHERE reason = 'email_bounced'`)).length, 0);
});

test('bounce: with the sender allowlist on, a bounce is still linked', async () => {
  const { emails } = await s1Request();
  const ack = emails.find((e) => e.template_key === 'request_ack')!;
  const config = testConfig({ INBOUND_SENDER_ALLOWLIST: 'sari@example.com' });
  assert.deepEqual(config.mail.senderAllowlist, ['sari@example.com']);
  assert.equal(kindOf(await bounce(config, { messageId: ack.provider_message_id, recipient: ack.to_ref })), 'recorded');
});

test('bounce S3: the lead timeline and the warning say the prospect heard nothing, until staff contact them', async () => {
  const tenant = 'tnt_s3bounce';
  await seedS3(db, tenant);
  const h = s3Harness(db, s3TestConfig(tenant), new FakeLlmProvider([leasingJson()]));
  await h.send(leasingEmail());
  await h.drain();
  const [reply] = await db.query<{ lead_id: string; to_ref: string; provider_message_id: string }>(`SELECT lead_id, to_ref, provider_message_id FROM s3_notifications WHERE status = 'sent'`);
  const has = async (): Promise<boolean> => (await checkS3Alerts(db, new Date())).some((a) => a.code === 's3_reply_undelivered');
  assert.equal(await has(), false);

  assert.equal(kindOf(await bounce(h.config, { messageId: reply!.provider_message_id, recipient: reply!.to_ref })), 'recorded');
  const events = await db.query<{ lead_id: string; reason: string }>(`SELECT lead_id, reason FROM s3_lead_events WHERE event_type = 'notification_skipped'`);
  assert.deepEqual(events, [{ lead_id: reply!.lead_id, reason: 'bounced' }]);
  assert.equal(await has(), true);

  await db.query(`UPDATE s3_leads SET status = 'contacted', first_contact_at = now() WHERE id = $1`, [reply!.lead_id]);
  assert.equal(await has(), false);
});

const S4_TENANT = 'tnt_s4bounce';
const SARI: Actor = { tokenId: 'tok_sari', actorId: 'Sari (tok_sari)', role: 'coordinator' };
const ANA: Actor = { tokenId: 'tok_ana', actorId: 'Ana (tok_ana)', role: 'admin' };

test('bounce S4: an invitation becomes undeliverable and raises the alert; a vendor who answers anyway is recorded', async () => {
  const opened = await openRfq(db, S4_TENANT);
  const config = s4TestConfig(S4_TENANT);
  const invite = opened.invites[BUDI]!;
  const status = async (): Promise<string> => (await db.query<{ status: string }>('SELECT status FROM s4_rfq_vendors WHERE id = $1', [invite.id]))[0]!.status;

  assert.equal(kindOf(await bounce(config, { messageId: invite.messageId, recipient: BUDI })), 'recorded');
  assert.equal(await status(), 'undeliverable');
  const events = await db.query<{ reason: string; rfq_vendor_id: string }>(`SELECT reason, rfq_vendor_id FROM s4_events WHERE event_type = 'email_undeliverable'`);
  assert.deepEqual(events, [{ reason: 'bounced', rfq_vendor_id: invite.id }]);
  const alert = (await checkS4Alerts(db, new Date())).find((a) => a.code === 's4_vendor_unreachable');
  assert.match(alert!.detail, new RegExp(invite.code));

  // The office called, and the vendor answered the same thread.
  const h = flow(db, S4_TENANT, copyingModel());
  await h.send(vendorEmail({ from: BUDI, inReplyTo: invite.messageId, text: quoteText('450.00') }));
  await h.drain();
  assert.equal(await status(), 'quoted');
  assert.ok(!(await checkS4Alerts(db, new Date())).some((a) => a.code === 's4_vendor_unreachable'));
});

test('bounce S4: a purchase order that did not arrive keeps its status, is named in the alert, and is cancelled without another email', async () => {
  const opened = await openRfq(db, S4_TENANT);
  const config = s4TestConfig(S4_TENANT);
  const h = flow(db, S4_TENANT, copyingModel());
  await h.send(vendorEmail({ from: SPARK, inReplyTo: opened.invites[SPARK]!.messageId, text: quoteText('520.00') }));
  await h.drain();
  const [quote] = await db.query<{ id: string }>(`SELECT id FROM s4_quotes WHERE status = 'active'`);
  const chosen = await selectQuote(db, {
    tenantId: S4_TENANT, rfqId: opened.rfqId, quoteId: quote!.id, amountMinor: 52_000, taxBasis: 'included', reason: 'only one quote came in',
    listVersion: await currentListVersion(db, S4_TENANT, opened.rfqId), actor: SARI, config: await loadS4Config(db, S4_TENANT), timeZone: 'UTC',
  });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const { poId } = chosen as { poId: string };
  assert.equal((await approvePo(db, { tenantId: S4_TENANT, poId, actor: ANA })).ok, true);
  await h.drain();
  const [sent] = await db.query<{ provider_message_id: string }>(`SELECT provider_message_id FROM s4_notifications WHERE template_key = 'po_issue' AND status = 'sent'`);

  assert.equal(kindOf(await bounce(config, { messageId: sent!.provider_message_id, recipient: SPARK, earlier: [opened.invites[SPARK]!.messageId] })), 'recorded');
  const [po] = await db.query<{ status: string; reference_code: string }>('SELECT status, reference_code FROM s4_purchase_orders WHERE id = $1', [poId]);
  assert.equal(po!.status, 'sent');
  const [invitation] = await db.query<{ status: string }>('SELECT status FROM s4_rfq_vendors WHERE id = $1', [opened.invites[SPARK]!.id]);
  assert.equal(invitation!.status, 'quoted', 'only the purchase order bounced');
  const alert = (await checkS4Alerts(db, new Date())).find((a) => a.code === 's4_vendor_unreachable');
  assert.match(alert!.detail, new RegExp(`1 PO\\(s\\): ${po!.reference_code}; call the vendor`));

  const cancelled = await cancelPo(db, { tenantId: S4_TENANT, poId, reason: 'the vendor never received it', actor: SARI });
  assert.deepEqual(cancelled.ok && { cancelEmail: cancelled.cancelEmail }, { cancelEmail: false });
  assert.ok(!(await checkS4Alerts(db, new Date())).some((a) => a.code === 's4_vendor_unreachable'));
});

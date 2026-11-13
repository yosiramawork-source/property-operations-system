import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import type { Db } from '../../../platform/state/db.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { extractionJson, harness, loadEmail, seedProperty, testConfig } from './harness.ts';

const TENANT = 'tnt_thread';
let db: Db;

afterEach(async () => {
  await db.close();
});

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedProperty(db, TENANT, {
    id: 's1prp_1',
    label: 'Harbour View Apartments',
    unit: '4B',
    address: '12 Harbour Street, Sydney',
  });
});

test('a reply to our acknowledgement never creates a second request', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const first = await loadEmail('01-plain.eml');

  const ingested = await ingestEmail({ db, config }, first);
  assert.equal(ingested.kind, 'created');
  await h.drain();

  const notifications = await db.query<{ provider_message_id: string }>(
    `SELECT provider_message_id FROM s1_notifications WHERE tenant_id = $1 AND template_key = 'request_ack'`,
    [TENANT],
  );
  const ackId = notifications[0]!.provider_message_id;
  assert.ok(ackId);

  const sentBefore = h.mail.sent.length;

  const reply = await loadEmail('04-reply-quoted.eml');
  reply.inReplyTo = ackId.replace(/[<>]/g, '');
  reply.references = [first.messageId, ackId.replace(/[<>]/g, '')];
  reply.text = 'Yes it is in Harbour View Apartments. The unit is 4B.';

  const followup = await ingestEmail({ db, config }, reply);
  assert.equal(followup.kind, 'created');
  const existing = await db.query<{ id: string }>('SELECT id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(
    'requestId' in followup ? followup.requestId : null,
    existing[0]!.id,
    'the follow-up event must carry the existing request id',
  );

  await h.drain();

  const requests = await db.query<{ id: string }>('SELECT id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(requests.length, 1, 'a threaded reply must attach to the existing request');

  const eventTypes = await db.query<{ type: string }>(
    'SELECT type FROM events WHERE tenant_id = $1 ORDER BY received_at',
    [TENANT],
  );
  assert.deepEqual(
    eventTypes.map((row) => row.type),
    ['maintenance.request.received', 'maintenance.request.followup'],
  );

  const timeline = await db.query<{ event_type: string; reason: string }>(
    `SELECT event_type, reason FROM s1_request_events
      WHERE tenant_id = $1 AND event_type IN ('note_added','notified') ORDER BY created_at`,
    [TENANT],
  );
  assert.ok(timeline.some((row) => row.reason === 'email_followup'));
  assert.equal(h.mail.sent.length, sentBefore, 'no second acknowledgement is sent for a follow-up');
});

test('a reply that supplies missing information moves the request to triage_ready', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({
      property_reference: null,
      unit_reference: null,
      issue_category: 'hvac',
      description_normalized: 'Air conditioner not cooling since Monday',
      confidence: { issue_category: 0.9, property_reference: 0 },
    }),
    extractionJson({
      property_reference: 'Harbour View Apartments',
      unit_reference: '4B',
      issue_category: 'hvac',
      description_normalized: 'Air conditioner not cooling since Monday, unit 4B Harbour View Apartments',
      confidence: { issue_category: 0.92, property_reference: 0.95 },
    }),
  ]);
  const h = harness(db, config, { llm });

  // The canned extraction above says the first email names no unit, so the
  // email must not name one either. The fixture says "unit 12A"; a reply that
  // then says "unit 4B" is two different units, which correctly goes to a
  // human (see the next test).
  const first = await loadEmail('02-html-only.eml');
  first.text = 'Hello, The air conditioner is not cooling at all. It has been like this since Monday.';
  await ingestEmail({ db, config }, first);
  await h.drain();

  const needsInfo = await db.query<{ status: string; id: string }>(
    'SELECT status, id FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(needsInfo[0]!.status, 'needs_info');

  const notification = await db.query<{ provider_message_id: string }>(
    `SELECT provider_message_id FROM s1_notifications WHERE tenant_id = $1 AND template_key = 'needs_info'`,
    [TENANT],
  );
  const messageId = notification[0]!.provider_message_id;

  const reply = await loadEmail('04-reply-quoted.eml');
  reply.inReplyTo = messageId.replace(/[<>]/g, '');
  reply.references = [messageId.replace(/[<>]/g, '')];
  reply.text = 'The air conditioner is in unit 4B at Harbour View Apartments.';

  await ingestEmail({ db, config }, reply);
  await h.drain();

  const after = await db.query<{ status: string; property_id: string }>(
    'SELECT status, property_id FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(after.length, 1);
  assert.equal(after[0]!.status, 'triage_ready');
  assert.equal(after[0]!.property_id, 's1prp_1');

  const orders = await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT]);
  assert.equal(orders.length, 1);
});

test('a reply that names a different unit than the first email goes to a human', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({
      property_reference: null,
      unit_reference: '12A',
      issue_category: 'hvac',
      description_normalized: 'Air conditioner not cooling since Monday',
      confidence: { issue_category: 0.9, property_reference: 0 },
    }),
    extractionJson({
      property_reference: 'Harbour View Apartments',
      unit_reference: '4B',
      issue_category: 'hvac',
      description_normalized: 'Air conditioner not cooling since Monday, unit 4B Harbour View Apartments',
      confidence: { issue_category: 0.92, property_reference: 0.95 },
    }),
  ]);
  const h = harness(db, config, { llm });

  // "unit 12A" in the first email, "unit 4B" in the reply.
  await ingestEmail({ db, config }, await loadEmail('02-html-only.eml'));
  await h.drain();
  const notification = await db.query<{ provider_message_id: string }>(
    `SELECT provider_message_id FROM s1_notifications WHERE tenant_id = $1 AND template_key = 'needs_info'`,
    [TENANT],
  );
  const messageId = notification[0]!.provider_message_id;

  const reply = await loadEmail('04-reply-quoted.eml');
  reply.inReplyTo = messageId.replace(/[<>]/g, '');
  reply.references = [messageId.replace(/[<>]/g, '')];
  reply.text = 'The air conditioner is in unit 4B at Harbour View Apartments.';
  await ingestEmail({ db, config }, reply);
  await h.drain();

  const after = await db.query<{ status: string; property_id: string | null }>(
    'SELECT status, property_id FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(after.length, 1);
  assert.notEqual(after[0]!.status, 'triage_ready');
  assert.equal(after[0]!.property_id, null);
  const orders = await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT]);
  assert.equal(orders.length, 0);
  const tasks = await db.query<{ reason: string; summary: string }>(
    'SELECT reason, summary FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL',
    [TENANT],
  );
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]!.reason, 'rule_conflict');
  assert.match(tasks[0]!.summary, /units: 12A, 4B/);
});

test('a forward without thread references is treated as a new request', async () => {
  const config = testConfig();
  const h = harness(db, config);

  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const forwarded = await loadEmail('01-plain.eml');
  forwarded.messageId = 'caf123.forwarded.9999@mail.example.com';
  forwarded.inReplyTo = null;
  forwarded.references = [];
  forwarded.subject = 'Fwd: Leaking tap in unit 4B';

  await ingestEmail({ db, config }, forwarded);
  await h.drain();

  const requests = await db.query('SELECT id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(requests.length, 2);
});

test('a reply to the reporter\'s own first email attaches to the same request', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const first = await loadEmail('01-plain.eml');
  await ingestEmail({ db, config }, first);
  await h.drain();

  // The reporter replies to what they sent, not to our acknowledgement.
  const reply = await loadEmail('04-reply-quoted.eml');
  reply.inReplyTo = first.messageId;
  reply.references = [first.messageId];
  reply.text = 'Forgot to say: it is the kitchen tap.';

  const followup = await ingestEmail({ db, config }, reply);
  assert.equal(followup.kind, 'created');
  const existing = await db.query<{ id: string }>('SELECT id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal('requestId' in followup ? followup.requestId : null, existing[0]!.id);

  await h.drain();
  const requests = await db.query('SELECT id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(requests.length, 1);
});

test('a reply after triage is recorded but never overwrites a human correction', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const first = await loadEmail('01-plain.eml');
  await ingestEmail({ db, config }, first);
  await h.drain();

  // A coordinator corrected the request after triage.
  await db.query(
    `UPDATE s1_requests
        SET urgency = 'emergency', urgency_source = 'human', issue_category = 'electrical', property_id = NULL
      WHERE tenant_id = $1`,
    [TENANT],
  );
  const ack = await db.query<{ provider_message_id: string }>(
    `SELECT provider_message_id FROM s1_notifications WHERE tenant_id = $1 AND template_key = 'request_ack'`,
    [TENANT],
  );
  const llmCallsBefore = h.llm.requests.length;

  const reply = await loadEmail('04-reply-quoted.eml');
  reply.inReplyTo = ack[0]!.provider_message_id;
  reply.references = [ack[0]!.provider_message_id];
  reply.text = 'Any update? It is still dripping.';
  const followup = await ingestEmail({ db, config }, reply);
  assert.equal(followup.kind, 'created');
  await h.drain();

  const request = await db.query<{
    status: string;
    urgency: string;
    urgency_source: string;
    issue_category: string;
    property_id: string | null;
    description_raw: string;
  }>(
    `SELECT status, urgency, urgency_source, issue_category, property_id, description_raw
       FROM s1_requests WHERE tenant_id = $1`,
    [TENANT],
  );
  assert.equal(request.length, 1);
  assert.equal(request[0]!.status, 'triage_ready');
  assert.equal(request[0]!.urgency, 'emergency');
  assert.equal(request[0]!.urgency_source, 'human');
  assert.equal(request[0]!.issue_category, 'electrical');
  assert.equal(request[0]!.property_id, null);
  assert.match(request[0]!.description_raw, /still dripping/, 'the reply text is kept as evidence');
  assert.equal(h.llm.requests.length, llmCallsBefore, 'no re-extraction once a human owns the request');

  const run = await db.query<{ status: string }>(
    'SELECT status FROM workflow_runs WHERE id = $1',
    ['runId' in followup ? followup.runId : ''],
  );
  assert.equal(run[0]!.status, 'COMPLETED');
});

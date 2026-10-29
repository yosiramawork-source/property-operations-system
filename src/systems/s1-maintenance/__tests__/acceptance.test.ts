import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { FakeMailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { TransientError } from '../../../shared/errors.ts';
import type { Db } from '../../../platform/state/db.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { sendNotification } from '../services/notification-service.ts';
import { extractionJson, harness, loadEmail, seedProperty, testConfig } from './harness.ts';

const TENANT = 'tnt_acme';
let db: Db;

afterEach(async () => {
  await db.close();
});

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, {
    id: TENANT,
    inboundAddresses: ['maintenance@example.com'],
    llmCostLimitUsd: 50,
  });
  await seedProperty(db, TENANT, {
    id: 's1prp_1',
    label: 'Harbour View Apartments',
    unit: '4B',
    address: '12 Harbour Street, Sydney',
  });
  await seedProperty(db, TENANT, {
    id: 's1prp_2',
    label: 'Riverside Flats',
    unit: '12A',
    address: '99 River Road, Sydney',
  });
});

test('AC-1/AC-4: one email becomes one request, one work order, full trail', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const email = await loadEmail('01-plain.eml');

  const ingested = await ingestEmail({ db, config }, email);
  assert.equal(ingested.kind, 'created');
  await h.drain();

  const requests = await db.query<{ id: string; status: string; reference_code: string; urgency: string }>(
    'SELECT id, status, reference_code, urgency FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.status, 'triage_ready');
  assert.match(requests[0]!.reference_code, /^MR-\d{4}-0001$/);

  const workOrders = await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT]);
  assert.equal(workOrders.length, 1);

  const events = await db.query<{ event_type: string }>(
    'SELECT event_type FROM s1_request_events WHERE request_id = $1 ORDER BY created_at',
    [requests[0]!.id],
  );
  const types = events.map((event) => event.event_type);
  for (const required of ['received', 'extracted', 'property_matched', 'status_changed', 'notified']) {
    assert.ok(types.includes(required), `timeline missing ${required}: ${types.join(',')}`);
  }

  const notifications = await db.query<{ template_key: string; status: string }>(
    'SELECT template_key, status FROM s1_notifications WHERE tenant_id = $1 ORDER BY template_key',
    [TENANT],
  );
  assert.deepEqual(
    notifications.map((row) => `${row.template_key}:${row.status}`),
    ['coordinator_alert:sent', 'request_ack:sent'],
  );

  const ro = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE tenant_id = $1', [TENANT]);
  assert.deepEqual(ro.map((row) => row.status), ['COMPLETED']);
});

test('AC-1: the same Message-ID five times creates one request and one work order', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const email = await loadEmail('01-plain.eml');

  for (let i = 0; i < 5; i += 1) {
    const result = await ingestEmail({ db, config }, email);
    assert.equal(result.kind, i === 0 ? 'created' : 'duplicate');
  }
  await h.drain();

  const counts = await db.query<{ requests: string; runs: string; orders: string }>(
    `SELECT (SELECT count(*) FROM s1_requests WHERE tenant_id = $1)::text AS requests,
            (SELECT count(*) FROM workflow_runs WHERE tenant_id = $1)::text AS runs,
            (SELECT count(*) FROM s1_work_orders WHERE tenant_id = $1)::text AS orders`,
    [TENANT],
  );
  assert.deepEqual(counts[0], { requests: '1', runs: '1', orders: '1' });
});

test('AC-2: a request without a known property asks the reporter instead of creating work', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({
      property_reference: null,
      unit_reference: null,
      description_normalized: 'Air conditioner not cooling since Monday',
      issue_category: 'hvac',
      confidence: { issue_category: 0.8, property_reference: 0 },
    }),
  ]);
  const h = harness(db, config, { llm });
  const email = await loadEmail('02-html-only.eml');

  await ingestEmail({ db, config }, email);
  await h.drain();

  const request = await db.query<{ status: string }>('SELECT status FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(request[0]!.status, 'needs_info');
  const orders = await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT]);
  assert.equal(orders.length, 0);

  const notifications = await db.query<{ template_key: string }>(
    'SELECT template_key FROM s1_notifications WHERE tenant_id = $1',
    [TENANT],
  );
  assert.deepEqual(notifications.map((row) => row.template_key), ['needs_info']);
});

test('AC-3: a flood keyword beats a model that says routine', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({
      description_normalized: 'Water everywhere under the kitchen sink, it is a flood',
      urgency: 'routine',
      confidence: { issue_category: 0.9, property_reference: 0.95 },
    }),
  ]);
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  email.text = 'Flood! Water everywhere under the kitchen sink in unit 4B, Harbour View Apartments.';

  await ingestEmail({ db, config }, email);
  await h.drain();

  const request = await db.query<{ urgency: string; urgency_source: string }>(
    'SELECT urgency, urgency_source FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request[0]!.urgency, 'emergency');
  assert.equal(request[0]!.urgency_source, 'rule');

  const timeline = await db.query<{ reason: string }>(
    `SELECT reason FROM s1_request_events WHERE tenant_id = $1 AND event_type = 'urgency_raised'`,
    [TENANT],
  );
  assert.ok(timeline.some((row) => row.reason === 'rule:keyword:flood'));
});

test('AC-6: a provider outage retries instead of losing the request', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([extractionJson()], new TransientError('provider timeout'));
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');

  const ingested = await ingestEmail({ db, config }, email);
  assert.equal(ingested.kind, 'created');
  await h.drain();

  const run = await db.query<{ status: string; failure_class: string; attempt: number }>(
    'SELECT status, failure_class, attempt FROM workflow_runs WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(run[0]!.status, 'RETRY_SCHEDULED');
  assert.equal(run[0]!.failure_class, 'transient');

  const events = await db.query('SELECT id FROM events WHERE tenant_id = $1', [TENANT]);
  assert.equal(events.length, 1, 'the event must survive a provider failure');
  const steps = await db.query<{ status: string; error_class: string }>(
    'SELECT status, error_class FROM workflow_steps WHERE run_id IS NOT NULL',
  );
  assert.ok(steps.some((row) => row.status === 'failed' && row.error_class === 'transient'));

  // Retry succeeds once the provider recovers.
  await db.query(`UPDATE workflow_runs SET next_retry_at = now() - interval '1 second' WHERE tenant_id = $1`, [
    TENANT,
  ]);
  const healthy = new FakeLlmProvider([extractionJson()]);
  const h2 = harness(db, config, { llm: healthy });
  await h2.drain();
  const after = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE tenant_id = $1', [TENANT]);
  assert.equal(after[0]!.status, 'COMPLETED');
});

test('AC-7: the same notification three times is sent once', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const request = await db.query<{ id: string; reference_code: string }>(
    'SELECT id, reference_code FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  const tenant = await db.query<{ id: string }>('SELECT id FROM tenants WHERE id = $1', [TENANT]);

  const results = [];
  for (let i = 0; i < 3; i += 1) {
    results.push(
      await sendNotification(
        { db, config, tenant: { tenantId: TENANT, systemKey: 's1-maintenance', locale: 'en', timezone: 'Australia/Sydney', limits: { monthlyLlmCostUsd: 50, maxRetries: 3 } }, mail: h.mail },
        {
          requestId: request[0]!.id,
          referenceCode: request[0]!.reference_code,
          templateKey: 'request_ack',
          toRef: 'sari@example.com',
          data: {
            referenceCode: request[0]!.reference_code,
            category: 'plumbing',
            urgency: 'routine',
            summary: 'tap',
          },
        },
      ),
    );
  }
  assert.deepEqual(results.map((result) => result.status), ['skipped_duplicate', 'skipped_duplicate', 'skipped_duplicate']);
  assert.equal(h.mail.sent.length, 2, 'ack went out once during the run; coordinator alert once');
  assert.ok(tenant[0]);
});

test('property conflict never creates a work order automatically', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({
      property_reference: null,
      unit_reference: '4B',
      confidence: { issue_category: 0.9, property_reference: 0.4 },
    }),
  ]);
  // Two units share "4B": a real ambiguity, not something to guess through.
  await seedProperty(db, TENANT, {
    id: 's1prp_3',
    label: 'Parkside Court',
    unit: '4B',
    address: '1 Park Road, Sydney',
  });

  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  email.text = 'Something broke in unit 4B, Harbour View Apartments.';

  await ingestEmail({ db, config }, email);
  await h.drain();

  const request = await db.query<{ status: string }>('SELECT status FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(request[0]!.status, 'new');
  const orders = await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT]);
  assert.equal(orders.length, 0);
  const hitl = await db.query<{ reason: string; decision: string | null }>(
    'SELECT reason, decision FROM hitl_tasks WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(hitl.length, 1);
  assert.equal(hitl[0]!.decision, null);
});

test('unknown recipient is rejected, never assigned to a guessed tenant', async () => {
  const config = testConfig();
  const email = await loadEmail('01-plain.eml');
  email.to = [{ address: 'someone-else@example.com', name: null }];
  const result = await ingestEmail({ db, config }, email);
  assert.deepEqual(result, { kind: 'unknown_recipient', address: 'someone-else@example.com' });
  const events = await db.query('SELECT id FROM events');
  assert.equal(events.length, 0);
});

test('mail from ourselves is ignored so an auto-reply cannot open a request', async () => {
  const config = testConfig();
  const email = await loadEmail('01-plain.eml');
  email.from = { address: 'maintenance@example.com', name: null };
  const result = await ingestEmail({ db, config }, email);
  assert.deepEqual(result, { kind: 'skipped', reason: 'self' });
});

test('AC-5: first response is recorded and measured from the received time', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const row = await db.query<{ seconds: string }>(
    `SELECT EXTRACT(EPOCH FROM (first_response_at - opened_at))::text AS seconds
       FROM s1_requests WHERE tenant_id = $1`,
    [TENANT],
  );
  assert.ok(row[0]!.seconds !== null);
  assert.ok(Number(row[0]!.seconds) < 120);
});

test('AC-8: every automated decision is explainable from stored rows alone', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const request = await db.query<{ id: string; issue_category: string; urgency: string; confidence_score: string }>(
    'SELECT id, issue_category, urgency, confidence_score FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  const extraction = await db.query<{ schema_valid: boolean; per_field_confidence: unknown }>(
    'SELECT schema_valid, per_field_confidence FROM s1_extractions WHERE request_id = $1',
    [request[0]!.id],
  );
  assert.equal(extraction.length, 1);
  assert.equal(extraction[0]!.schema_valid, true);
  assert.ok(extraction[0]!.per_field_confidence);
  assert.equal(request[0]!.issue_category, 'plumbing');
  assert.ok(request[0]!.confidence_score !== null);
});

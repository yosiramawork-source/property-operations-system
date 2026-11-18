import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import type { Pipeline, StepContext } from '../../../platform/orchestration/types.ts';
import { nextTickDelayMs, runOnce } from '../../../platform/orchestration/worker.ts';
import { closeDlq, listOpenDlq, replayDlq, settleReplayed } from '../../../platform/orchestration/dlq.ts';
import { getTenantContext } from '../../../platform/tenancy/tenant-context.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { mergeFollowupStep } from '../steps/merge-followup.ts';
import { prepareStep } from '../steps/prepare.ts';
import { harness, loadEmail, seedProperty, testConfig, type Harness } from './harness.ts';

const TENANT = 'tnt_safety';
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

async function stepContext(h: Harness, runId: string, eventId: string): Promise<StepContext> {
  const tenant = await getTenantContext(db, TENANT, 's1-maintenance');
  assert.ok(tenant);
  return {
    db,
    config: h.config,
    tenant,
    llm: h.llm,
    mail: h.mail,
    runId,
    eventId,
    stepName: 'prepare',
    attempt: 1,
    outputs: {},
  };
}

test('prepare: running the step again reuses the request instead of failing the run', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const ingested = await ingestEmail({ db, config }, await loadEmail('06-attachment.eml'));
  assert.equal(ingested.kind, 'created');
  if (ingested.kind !== 'created') return;

  // The worker died after the step committed but before it was recorded as done.
  const ctx = await stepContext(h, ingested.runId, ingested.eventId);
  const first = await prepareStep.run(ctx);
  const second = await prepareStep.run(ctx);
  assert.deepEqual(second, first);

  const requests = await db.query('SELECT id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(requests.length, 1);
  const received = await db.query(
    `SELECT id FROM s1_request_events WHERE tenant_id = $1 AND event_type = 'received'`,
    [TENANT],
  );
  assert.equal(received.length, 1);
  const counter = await db.query<{ last_value: number }>(
    'SELECT last_value FROM s1_reference_counters WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(counter[0]!.last_value, 1, 'no reference number is burned by the second pass');
});

test('worker: a dropped database connection inside a step is retried, not quarantined', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));

  const flaky: Pipeline = {
    systemKey: 's1-maintenance',
    eventType: 'maintenance.request.received',
    steps: [
      {
        name: 'prepare',
        async run() {
          throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        },
      },
    ],
  };
  const outcomes = await runOnce({ db, config, llm: h.llm, mail: h.mail }, [flaky], { limit: 1 });
  assert.equal(outcomes[0]!.status, 'RETRY_SCHEDULED');

  const run = await db.query<{ status: string; failure_class: string }>(
    'SELECT status, failure_class FROM workflow_runs WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(run[0]!.status, 'RETRY_SCHEDULED');
  assert.equal(run[0]!.failure_class, 'transient');
  const dlq = await db.query('SELECT id FROM dlq_items WHERE tenant_id = $1', [TENANT]);
  assert.equal(dlq.length, 0);
});

test('worker: a defect in a step still goes to the DLQ', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));

  const broken: Pipeline = {
    systemKey: 's1-maintenance',
    eventType: 'maintenance.request.received',
    steps: [
      {
        name: 'prepare',
        async run() {
          throw new Error('cannot read properties of undefined');
        },
      },
    ],
  };
  const outcomes = await runOnce({ db, config, llm: h.llm, mail: h.mail }, [broken], { limit: 1 });
  assert.equal(outcomes[0]!.status, 'FAILED_TERMINAL');
  const dlq = await db.query('SELECT id FROM dlq_items WHERE tenant_id = $1', [TENANT]);
  assert.equal(dlq.length, 1);
});

test('follow-up: a reply is merged once, and its attachments are recorded', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const ack = await db.query<{ provider_message_id: string }>(
    `SELECT provider_message_id FROM s1_notifications WHERE tenant_id = $1 AND template_key = 'request_ack'`,
    [TENANT],
  );
  const reply = await loadEmail('06-attachment.eml');
  assert.ok(reply.attachments.length > 0, 'the fixture must carry an attachment');
  reply.inReplyTo = ack[0]!.provider_message_id;
  reply.references = [ack[0]!.provider_message_id];
  reply.text = 'Here is a photo of the tap.';

  const ingested = await ingestEmail({ db, config }, reply);
  assert.equal(ingested.kind, 'created');
  if (ingested.kind !== 'created') return;

  const ctx = await stepContext(h, ingested.runId, ingested.eventId);
  await mergeFollowupStep.run(ctx);
  await mergeFollowupStep.run(ctx);

  const request = await db.query<{ id: string; description_raw: string }>(
    'SELECT id, description_raw FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request.length, 1);
  assert.equal(request[0]!.description_raw.split('Here is a photo of the tap.').length - 1, 1);

  const notes = await db.query(
    `SELECT id FROM s1_request_events
      WHERE tenant_id = $1 AND event_type = 'note_added' AND reason = 'email_followup'`,
    [TENANT],
  );
  assert.equal(notes.length, 1);

  const attachments = await db.query<{ request_id: string }>(
    'SELECT request_id FROM s1_attachments WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(attachments.length, reply.attachments.length);
  assert.ok(attachments.every((row) => row.request_id === request[0]!.id));
});

test('llm: the configured timeout reaches the provider', async () => {
  const config = testConfig({ LLM_TIMEOUT_MS: '1234' });
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();
  assert.ok(h.llm.requests.length > 0);
  assert.equal(h.llm.requests[0]!.timeoutMs, 1234);
});

test('worker: once told to stop, it finishes the run in hand and claims no more', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const first = await loadEmail('01-plain.eml');
  const second = await loadEmail('01-plain.eml');
  second.messageId = '<second-request@example.com>';
  await ingestEmail({ db, config }, first);
  await ingestEmail({ db, config }, second);

  const quick: Pipeline = {
    systemKey: 's1-maintenance',
    eventType: 'maintenance.request.received',
    steps: [{ name: 'prepare', async run() { return { kind: 'done', output: {} }; } }],
  };
  let stopping = false;
  const outcomes = await runOnce({ db, config, llm: h.llm, mail: h.mail }, [quick], {
    limit: 20,
    shouldStop: () => {
      const answer = stopping;
      stopping = true; // a stop signal arrives while the first run is being processed
      return answer;
    },
  });

  assert.equal(outcomes.length, 1, 'the second run waits for the next worker');
  const waiting = await db.query<{ status: string }>(
    "SELECT status FROM workflow_runs WHERE tenant_id = $1 AND status = 'RECEIVED'",
    [TENANT],
  );
  assert.equal(waiting.length, 1);
});

test('dlq: a failed run is listed, replayed after the fix, and closed once it finishes', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  const deps = { db, config, llm: h.llm, mail: h.mail };
  const step = (fail: boolean): Pipeline => ({
    systemKey: 's1-maintenance',
    eventType: 'maintenance.request.received',
    steps: [{ name: 'prepare', async run() { if (fail) throw new Error('cannot read properties of undefined'); return { kind: 'done', output: {} }; } }],
  });

  await runOnce(deps, [step(true)], { limit: 1 });
  const open = await listOpenDlq(db);
  assert.equal(open.length, 1);

  assert.deepEqual(await replayDlq(db, { target: 'all', actor: 'ops@example.com' }), [open[0]!.runId]);
  assert.equal((await listOpenDlq(db)).length, 0, 'a replayed item no longer needs a person');
  assert.equal(await settleReplayed(db), 0, 'not closed while the run is still waiting to run');

  const outcomes = await runOnce(deps, [step(false)], { limit: 1 });
  assert.equal(outcomes[0]!.status, 'COMPLETED');
  assert.equal(await settleReplayed(db), 1);

  const audit = await db.query<{ action: string; actor_id: string }>('SELECT action, actor_id FROM audit_log WHERE action LIKE $1', ['dlq.%']);
  assert.deepEqual(audit, [{ action: 'dlq.replay', actor_id: 'ops@example.com' }]);
});

test('dlq: a run that should not run again is closed with a reason, not replayed', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  const broken: Pipeline = {
    systemKey: 's1-maintenance',
    eventType: 'maintenance.request.received',
    steps: [{ name: 'prepare', async run() { throw new Error('cannot read properties of undefined'); } }],
  };
  await runOnce({ db, config, llm: h.llm, mail: h.mail }, [broken], { limit: 1 });
  const [entry] = await listOpenDlq(db);

  assert.deepEqual(await replayDlq(db, { target: 'run_does_not_exist', actor: 'ops@example.com' }), []);
  assert.equal(await closeDlq(db, { runId: entry!.runId!, actor: 'ops@example.com', reason: 'test email, not a request' }), 1);
  assert.equal((await listOpenDlq(db)).length, 0);
  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [entry!.runId]);
  assert.equal(run[0]!.status, 'FAILED_TERMINAL', 'closing does not run it again');
});

test('worker: after failed ticks the wait doubles up to a minute, and resets on success', () => {
  assert.equal(nextTickDelayMs(0, 2_000), 2_000);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((n) => nextTickDelayMs(n, 2_000)), [4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
});

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { FakeMailSender } from '../../adapters/email/smtp-sender.ts';
import { loadConfig } from '../../config.ts';
import { FakeLlmProvider } from '../../llm/types.ts';
import { resetDb, seedTenant, testDb, TEST_DATABASE_URL } from '../../state/__tests__/test-db.ts';
import type { Db } from '../../state/db.ts';
import { AuthError, BusinessRuleError, TransientError, classifyError } from '../../../shared/errors.ts';
import { decideTask } from '../../hitl/service.ts';
import { replayDlq } from '../dlq.ts';
import { RETRY_DELAYS_MS, backoffMs } from '../run-state.ts';
import type { Pipeline, RunOutcome } from '../types.ts';
import { runOnce } from '../worker.ts';

// Gap 1 of docs/plans/platform-gaps-before-vps.md: a network outage of a few
// minutes must not send the email in hand to the DLQ (chaos test S1-C5).

const TENANT = 'tnt_retry';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT });
  await db.query(`INSERT INTO events (id, tenant_id, source, external_id, type, occurred_at, payload) VALUES ('evt_retry', $1, 'manual', 'retry-1', 'test.retry', now(), '{}')`, [TENANT]);
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, event_id, status) VALUES ('run_retry', $1, 's1-maintenance', 'evt_retry', 'RECEIVED')`, [TENANT]);
});
afterEach(async () => {
  await db.close();
});

const config = loadConfig({ DATABASE_URL: TEST_DATABASE_URL, TENANT_ID: TENANT, INTERNAL_API_TOKEN: 'test-token', LLM_MODE: 'fake', LLM_MODEL: 'fake-model' });

/** A pipeline of one step that fails with `error` until `failures` attempts are used up. */
function failing(error: () => Error, failures = Infinity): { pipeline: Pipeline; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    pipeline: {
      systemKey: 's1-maintenance',
      eventType: 'test.retry',
      steps: [
        {
          name: 'send',
          async run() {
            calls += 1;
            if (calls <= failures) throw error();
            return { kind: 'done', output: {} };
          },
        },
      ],
    },
  };
}

/** Runs the worker until nothing is scheduled any more, as if every wait had passed; returns each planned wait in ms. */
async function drain(pipeline: Pipeline): Promise<{ waits: number[]; last: RunOutcome }> {
  const waits: number[] = [];
  for (;;) {
    const before = Date.now();
    const [outcome] = await runOnce({ db, config, llm: new FakeLlmProvider([]), mail: new FakeMailSender() }, [pipeline]);
    assert.ok(outcome, 'the run was claimed');
    if (outcome.status !== 'RETRY_SCHEDULED') return { waits, last: outcome };
    const [run] = await db.query<{ next_retry_at: Date }>(`SELECT next_retry_at FROM workflow_runs WHERE id = 'run_retry'`);
    waits.push(run!.next_retry_at.getTime() - before);
    await db.query(`UPDATE workflow_runs SET next_retry_at = now() - interval '1 second' WHERE id = 'run_retry'`);
  }
}

test('retry schedule: 30 s, 1, 2, 5 and 10 minutes, each within 20%, about 18 minutes in all', () => {
  assert.deepEqual([...RETRY_DELAYS_MS], [30_000, 60_000, 120_000, 300_000, 600_000]);
  assert.equal(RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0) / 60_000, 18.5);
  for (const [index, base] of RETRY_DELAYS_MS.entries()) {
    for (let i = 0; i < 200; i += 1) {
      const wait = backoffMs(index + 1);
      assert.ok(wait >= base * 0.8 && wait <= base * 1.2, `retry ${index + 1}: ${wait} ms`);
    }
  }
  assert.ok(backoffMs(99) <= 720_000, 'never longer than the last step');
});

test('worker: a network failure is retried five times on that schedule, then goes to the DLQ', async () => {
  const { pipeline, calls } = failing(() => new TransientError('smtp send failed: getaddrinfo ENOTFOUND'));
  const { waits, last } = await drain(pipeline);
  assert.equal(last.status, 'FAILED_TERMINAL');
  assert.equal(calls(), 6, 'the first attempt and five retries');
  assert.equal(waits.length, RETRY_DELAYS_MS.length);
  for (const [index, wait] of waits.entries()) {
    const base = RETRY_DELAYS_MS[index]!;
    assert.ok(wait >= base * 0.8 && wait <= base * 1.2 + 5_000, `wait ${index + 1} was ${wait} ms`);
  }
  const dlq = await db.query<{ failure_class: string }>('SELECT failure_class FROM dlq_items');
  assert.deepEqual(dlq.map((row) => row.failure_class), ['transient']);
});

test('worker: an outage that ends within the schedule leaves nothing in the DLQ', async () => {
  const { pipeline } = failing(() => new TransientError('smtp send failed'), 4);
  const { waits, last } = await drain(pipeline);
  assert.equal(last.status, 'COMPLETED');
  assert.ok(waits.reduce((sum, ms) => sum + ms, 0) > 6 * 60_000, 'four retries cover more than six minutes, where the old schedule stopped at 3.5');
  assert.equal((await db.query('SELECT 1 FROM dlq_items')).length, 0);
});

test('worker: a decision or a replay gives the run all its retries back', async () => {
  // The run waits for a person three times, so it is claimed four times before the network fails.
  let questions = 0;
  let failures = 0;
  const pipeline: Pipeline = {
    systemKey: 's1-maintenance',
    eventType: 'test.retry',
    steps: [
      {
        name: 'send',
        async run() {
          questions += 1;
          if (questions <= 3) return { kind: 'wait_human', reason: 'rule_conflict', summary: `question ${questions}` };
          failures += 1;
          throw new TransientError('smtp send failed');
        },
      },
    ],
  };
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await drain(pipeline)).last.status, 'NEEDS_HUMAN');
    const [task] = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE decided_at IS NULL');
    await decideTask(db, { tenantId: TENANT, taskId: task!.id, decision: 'approve', decidedBy: 'ops@example.com' });
  }
  const afterDecision = await drain(pipeline);
  assert.equal(afterDecision.last.status, 'FAILED_TERMINAL');
  assert.equal(afterDecision.waits.length, RETRY_DELAYS_MS.length, 'five retries, as if nobody had been asked');
  assert.equal(failures, 6);

  assert.deepEqual(await replayDlq(db, { target: 'all', actor: 'ops@example.com' }), ['run_retry']);
  const afterReplay = await drain(pipeline);
  assert.equal(afterReplay.waits.length, RETRY_DELAYS_MS.length, 'a replay during the same outage does not fall straight back into the DLQ');
});

test('worker: the pipeline sets how long a task stays open, also for an error; an unreadable configuration means 24 hours', async () => {
  const hours = async (reviewExpiryHours: Pipeline['reviewExpiryHours']): Promise<number> => {
    await db.query('DELETE FROM hitl_tasks');
    await db.query(`UPDATE workflow_runs SET status = 'READY' WHERE id = 'run_retry'`);
    const { pipeline } = failing(() => new BusinessRuleError('a person must look'));
    const { last } = await drain({ ...pipeline, reviewExpiryHours });
    assert.equal(last.status, 'NEEDS_HUMAN');
    const [task] = await db.query<{ hours: number }>('SELECT round(extract(epoch FROM expires_at - created_at) / 3600)::int AS hours FROM hitl_tasks');
    return task!.hours;
  };
  assert.equal(await hours(undefined), 24);
  assert.equal(await hours(async () => 168), 168);
  assert.equal(await hours(async () => Promise.reject(new Error('invalid config'))), 24);
});

test('worker: a refused password is still retried only once', async () => {
  const { pipeline, calls } = failing(() => new AuthError('smtp authentication failed'));
  const { last } = await drain(pipeline);
  assert.equal(last.status, 'FAILED_TERMINAL');
  assert.equal(calls(), 2);
});

test('errors: "no DNS" (ENOTFOUND) is a network failure, not a permanent one', () => {
  assert.equal(classifyError(Object.assign(new Error('getaddrinfo ENOTFOUND db'), { code: 'ENOTFOUND' })), 'transient');
  assert.equal(classifyError(new Error('something else')), 'permanent');
});

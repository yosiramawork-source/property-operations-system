import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { decideTask, expireOverdue, openTask } from '../../../platform/hitl/service.ts';
import type { Db } from '../../../platform/state/db.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { extractionJson, harness, loadEmail, seedProperty, testConfig } from './harness.ts';

const TENANT = 'tnt_hitl';
let db: Db;

afterEach(async () => {
  await db.close();
});

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedProperty(db, TENANT, { id: 's1prp_1', label: 'Harbour View Apartments', unit: '4B', address: '12 Harbour Street' });
  await seedProperty(db, TENANT, { id: 's1prp_2', label: 'Parkside Court', unit: '4B', address: '1 Park Road' });
});

async function parkAmbiguous(): Promise<{ runId: string; taskId: string }> {
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({ property_reference: null, unit_reference: '4B', confidence: { issue_category: 0.9, property_reference: 0.4 } }),
  ]);
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  email.text = 'Something broke in unit 4B at Harbour View Apartments.';
  await ingestEmail({ db, config }, email);
  await h.drain();

  const task = await db.query<{ id: string; run_id: string }>(
    'SELECT id, run_id FROM hitl_tasks WHERE tenant_id = $1',
    [TENANT],
  );
  return { runId: task[0]!.run_id, taskId: task[0]!.id };
}

test('HITL: an ambiguous request waits for a human and creates no work order', async () => {
  const { runId } = await parkAmbiguous();
  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(run[0]!.status, 'NEEDS_HUMAN');
  const orders = await db.query('SELECT id FROM s1_work_orders');
  assert.equal(orders.length, 0);
});

/** The model is unsure of the category; the property itself is clear. */
async function parkUnsureCategory(): Promise<{ runId: string; taskId: string }> {
  await seedProperty(db, TENANT, { id: 's1prp_3', label: 'Riverside Flats', unit: '7', address: '99 River Road' });
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({
      property_reference: 'Riverside Flats',
      unit_reference: '7',
      confidence: { issue_category: 0.4, property_reference: 0.95 },
    }),
  ]);
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  // The fixture subject names unit 4B; a second unit would be a two-location request.
  email.subject = 'Problem in unit 7';
  email.text = 'Something broke in unit 7 at Riverside Flats.';
  await ingestEmail({ db, config }, email);
  await h.drain();

  const task = await db.query<{ id: string; run_id: string; reason: string }>(
    'SELECT id, run_id, reason FROM hitl_tasks WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(task[0]!.reason, 'low_confidence');
  return { runId: task[0]!.run_id, taskId: task[0]!.id };
}

test('HITL: approving resumes the same run and creates the work order', async () => {
  // Approving as proposed needs a request that already has a property; the
  // ambiguous-property case is covered by the next test.
  const { runId, taskId } = await parkUnsureCategory();
  await decideTask(db, { tenantId: TENANT, taskId, decision: 'approve', decidedBy: 'coordinator@example.com' });

  const resumed = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(resumed[0]!.status, 'READY');

  const config = testConfig();
  const h = harness(db, config, { llm: new FakeLlmProvider([extractionJson()]) });
  await h.drain();

  const request = await db.query<{ status: string; property_id: string }>(
    'SELECT status, property_id FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request[0]!.status, 'triage_ready');
  const orders = await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT]);
  assert.equal(orders.length, 1);
});

test('HITL: approving an ambiguous property without choosing one goes back to a person, not to a work order', async () => {
  // decideTask directly, bypassing the HTTP check: this is the pipeline's own guard.
  const { runId, taskId } = await parkAmbiguous();
  await decideTask(db, { tenantId: TENANT, taskId, decision: 'approve', decidedBy: 'coordinator@example.com' });

  const config = testConfig();
  const h = harness(db, config, { llm: new FakeLlmProvider([extractionJson()]) });
  await h.drain();

  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(run[0]!.status, 'NEEDS_HUMAN');
  const request = await db.query<{ status: string; property_id: string | null }>(
    'SELECT status, property_id FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.notEqual(request[0]!.status, 'triage_ready');
  assert.equal(request[0]!.property_id, null);
  assert.equal((await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT])).length, 0);

  const open = await db.query<{ id: string; reason: string; summary: string }>(
    'SELECT id, reason, summary FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL AND decided_at IS NULL',
    [TENANT],
  );
  assert.equal(open.length, 1);
  assert.notEqual(open[0]!.id, taskId);
  assert.equal(open[0]!.reason, 'rule_conflict');
  assert.match(open[0]!.summary, /without a property/);

  // The second decision chooses the building, and the work goes ahead.
  await decideTask(db, { tenantId: TENANT, taskId: open[0]!.id, decision: 'edit', payload: { property_id: 's1prp_1' }, decidedBy: 'coordinator@example.com' });
  await h.drain();
  const done = await db.query<{ status: string; property_id: string }>('SELECT status, property_id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(done[0]!.status, 'triage_ready');
  assert.equal(done[0]!.property_id, 's1prp_1');
  assert.equal((await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT])).length, 1);
});

test('HITL: an edit replaces the property before work is created', async () => {
  const { taskId } = await parkAmbiguous();
  await decideTask(db, {
    tenantId: TENANT,
    taskId,
    decision: 'edit',
    payload: { property_id: 's1prp_2', unit_reference: '4B' },
    decidedBy: 'coordinator@example.com',
  });

  const config = testConfig();
  const h = harness(db, config, { llm: new FakeLlmProvider([extractionJson()]) });
  await h.drain();

  const request = await db.query<{ status: string; property_id: string; urgency_source: string }>(
    'SELECT status, property_id, urgency_source FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request[0]!.status, 'triage_ready');
  assert.equal(request[0]!.property_id, 's1prp_2');
  assert.equal(request[0]!.urgency_source, 'human');
});

test('HITL: rejecting closes the request without a work order', async () => {
  const { taskId, runId } = await parkAmbiguous();
  await decideTask(db, { tenantId: TENANT, taskId, decision: 'reject', payload: { reason: 'not a maintenance issue' }, decidedBy: 'coordinator@example.com' });

  const config = testConfig();
  const h = harness(db, config, { llm: new FakeLlmProvider([extractionJson()]) });
  await h.drain();

  const request = await db.query<{ status: string }>('SELECT status FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(request[0]!.status, 'rejected');
  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(run[0]!.status, 'REJECTED');
  const orders = await db.query('SELECT id FROM s1_work_orders');
  assert.equal(orders.length, 0);
});

test('HITL: a decided task cannot be decided twice', async () => {
  const { taskId } = await parkAmbiguous();
  await decideTask(db, { tenantId: TENANT, taskId, decision: 'approve', decidedBy: 'coordinator@example.com' });
  await assert.rejects(
    () => decideTask(db, { tenantId: TENANT, taskId, decision: 'reject', decidedBy: 'coordinator@example.com' }),
    /already decided/,
  );
});

test('HITL: an expired task escalates the run instead of hanging', async () => {
  const { runId } = await parkAmbiguous();
  await db.query(`UPDATE hitl_tasks SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1`, [TENANT]);
  const expired = await expireOverdue(db);
  assert.equal(expired, 1);

  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(run[0]!.status, 'EXPIRED');

  const task = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE tenant_id = $1', [TENANT]);
  await assert.rejects(
    () => decideTask(db, { tenantId: TENANT, taskId: task[0]!.id, decision: 'approve', decidedBy: 'x' }),
    /expired/,
  );
});

const AMBIGUOUS = extractionJson({
  property_reference: null,
  unit_reference: '4B',
  confidence: { issue_category: 0.9, property_reference: 0.4 },
});

/** Ingests one email whose extraction is unparseable twice, so `extract` asks for a human. */
async function parkFailedExtraction(): Promise<{ runId: string; taskId: string }> {
  const config = testConfig();
  const h = harness(db, config, { llm: new FakeLlmProvider(['not json', 'still not json']) });
  const email = await loadEmail('01-plain.eml');
  email.text = 'Something broke in unit 4B at Harbour View Apartments.';
  await ingestEmail({ db, config }, email);
  await h.drain();
  const task = await db.query<{ id: string; run_id: string; step_name: string }>(
    'SELECT id, run_id, step_name FROM hitl_tasks WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(task.length, 1);
  assert.equal(task[0]!.step_name, 'extract');
  return { runId: task[0]!.run_id, taskId: task[0]!.id };
}

test('HITL: an approval given to an earlier step is not reused as the gate decision', async () => {
  const { runId, taskId } = await parkFailedExtraction();
  await decideTask(db, { tenantId: TENANT, taskId, decision: 'approve', decidedBy: 'coordinator@example.com' });

  // Extraction now succeeds, but the property is ambiguous: the gate needs its own human decision.
  const h = harness(db, testConfig(), { llm: new FakeLlmProvider([AMBIGUOUS]) });
  await h.drain();

  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(run[0]!.status, 'NEEDS_HUMAN');
  const orders = await db.query('SELECT id FROM s1_work_orders');
  assert.equal(orders.length, 0, 'no work order without a decision on the gate itself');

  const open = await db.query<{ step_name: string }>(
    'SELECT step_name FROM hitl_tasks WHERE run_id = $1 AND decision IS NULL AND decided_at IS NULL',
    [runId],
  );
  assert.deepEqual(open.map((row) => row.step_name), ['resolve_decision']);
});

test('HITL: needing a human twice for the same reason opens a second task', async () => {
  const { runId, taskId } = await parkFailedExtraction();
  await decideTask(db, { tenantId: TENANT, taskId, decision: 'approve', decidedBy: 'coordinator@example.com' });

  // The retry fails the same way: the run must be visible in the queue again.
  const h = harness(db, testConfig(), { llm: new FakeLlmProvider(['not json', 'still not json']) });
  await h.drain();

  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(run[0]!.status, 'NEEDS_HUMAN');
  const tasks = await db.query<{ decision: string | null }>(
    'SELECT decision FROM hitl_tasks WHERE run_id = $1 ORDER BY created_at',
    [runId],
  );
  assert.deepEqual(tasks.map((row) => row.decision), ['approve', null]);
});

test('HITL: an unusable edit goes back to a human instead of killing the run', async () => {
  const { runId, taskId } = await parkAmbiguous();
  // Written straight to the service, as a caller other than the HTTP route could.
  await decideTask(db, {
    tenantId: TENANT,
    taskId,
    decision: 'edit',
    payload: { issue_category: 'roofing' },
    decidedBy: 'coordinator@example.com',
  });

  const h = harness(db, testConfig(), { llm: new FakeLlmProvider([extractionJson()]) });
  await h.drain();

  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(run[0]!.status, 'NEEDS_HUMAN');
  const dlq = await db.query('SELECT id FROM dlq_items WHERE tenant_id = $1', [TENANT]);
  assert.equal(dlq.length, 0);
  const tasks = await db.query<{ decision: string | null }>(
    'SELECT decision FROM hitl_tasks WHERE run_id = $1 ORDER BY created_at',
    [runId],
  );
  assert.deepEqual(tasks.map((row) => row.decision), ['edit', null]);
  const request = await db.query<{ issue_category: string }>(
    'SELECT issue_category FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.notEqual(request[0]!.issue_category, 'roofing');
});

test('HITL: a decision is all-or-nothing', async () => {
  const { runId, taskId } = await parkAmbiguous();

  // Same database, except the audit write fails: the last of the three writes.
  const failingOnAudit: Db = {
    query: db.query,
    close: db.close,
    tx: (fn) =>
      db.tx((tx) =>
        fn({
          ...tx,
          query: async <T extends object>(sql: string, params?: unknown[]) => {
            if (sql.includes('INSERT INTO audit_log')) throw new Error('audit write failed');
            return tx.query<T>(sql, params);
          },
        }),
      ),
  };

  await assert.rejects(
    () => decideTask(failingOnAudit, { tenantId: TENANT, taskId, decision: 'approve', decidedBy: 'coordinator@example.com' }),
    /audit write failed/,
  );

  // Neither half survived: the task is still open and the run is still waiting.
  const task = await db.query<{ decision: string | null }>('SELECT decision FROM hitl_tasks WHERE id = $1', [taskId]);
  assert.equal(task[0]!.decision, null);
  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE id = $1', [runId]);
  assert.equal(run[0]!.status, 'NEEDS_HUMAN');
});

test('HITL: opening the same task twice is idempotent', async () => {
  const { runId } = await parkAmbiguous();
  const config = testConfig();
  const h = harness(db, config, { llm: new FakeLlmProvider([extractionJson()]) });
  // A second pass over the same run must not create a second task.
  await openTask(db, { tenantId: TENANT, runId, reason: 'rule_conflict', summary: 'again', proposed: {} });
  await h.drain();
  const tasks = await db.query('SELECT id FROM hitl_tasks WHERE tenant_id = $1', [TENANT]);
  assert.equal(tasks.length, 1);
});

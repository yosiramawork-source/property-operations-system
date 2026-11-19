import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { checkAlerts } from '../../observability/metrics.ts';
import { resetDb, seedTenant, testDb } from '../../state/__tests__/test-db.ts';
import type { Db } from '../../state/db.ts';
import { decideTask, expireOverdue, openTask, reopenExpired } from '../service.ts';

// Until 19 November 2026 an expired task left its run at EXPIRED with no alert
// and no way back. Now it is reported, and an operator can reopen it.

const TENANT = 'tnt_expired';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT });
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, status) VALUES ('run_x', $1, 's1-maintenance', 'NEEDS_HUMAN')`, [TENANT]);
  await openTask(db, { tenantId: TENANT, runId: 'run_x', stepName: 'resolve_decision', reason: 'rule_conflict', summary: 'Which unit?', proposed: { a: 1 } });
  await db.query(`UPDATE hitl_tasks SET expires_at = now() - interval '1 minute' WHERE run_id = 'run_x'`);
  await expireOverdue(db);
});

afterEach(async () => {
  await db.close();
});

test('expired: a run nobody decided in time raises hitl_expired', async () => {
  const alerts = await checkAlerts(db, new Date());
  const expired = alerts.find((alert) => alert.code === 'hitl_expired');
  assert.ok(expired);
  assert.equal(expired.severity, 'critical');
  assert.match(expired.detail, /1 run\(s\)/);
});

test('expired: reopening gives the run back to a person with the same question and a new deadline', async () => {
  const reopened = await reopenExpired(db, { runId: 'run_x', actor: 'ops@example.com', expiresInHours: 12 });
  assert.ok(reopened);
  const run = await db.query<{ status: string }>(`SELECT status FROM workflow_runs WHERE id = 'run_x'`);
  assert.equal(run[0]!.status, 'NEEDS_HUMAN');
  const tasks = await db.query<{ id: string; summary: string; step_name: string; decided_at: Date | null }>(
    `SELECT id, summary, step_name, decided_at FROM hitl_tasks WHERE run_id = 'run_x' ORDER BY created_at`,
  );
  assert.equal(tasks.length, 2);
  assert.equal(tasks[1]!.summary, 'Which unit?');
  assert.equal(tasks[1]!.step_name, 'resolve_decision');
  assert.equal(tasks[1]!.decided_at, null);
  assert.equal((await checkAlerts(db, new Date())).some((alert) => alert.code === 'hitl_expired'), false);

  const decided = await decideTask(db, { tenantId: TENANT, taskId: tasks[1]!.id, decision: 'reject', decidedBy: 'ops@example.com' });
  assert.equal(decided.resumed, true);
  const audit = await db.query(`SELECT id FROM audit_log WHERE action = 'hitl.reopened' AND run_id = 'run_x'`);
  assert.equal(audit.length, 1);
  assert.equal(await reopenExpired(db, { runId: 'run_x', actor: 'ops@example.com' }), null, 'only an EXPIRED run can be reopened');
});

import { newId } from '../../shared/ids.ts';
import type { Db, Queryable } from '../state/db.ts';

export type HitlTaskRow = {
  id: string;
  tenant_id: string;
  run_id: string;
  reason: string;
  summary: string;
  proposed: unknown;
  decision: 'approve' | 'edit' | 'reject' | null;
  decision_payload: unknown;
  decided_by: string | null;
  decided_at: Date | null;
  expires_at: Date;
};

export async function openTask(
  db: Db,
  input: {
    tenantId: string;
    runId: string;
    /** The step that is asking. A decision only ever answers the step that asked. */
    stepName?: string;
    reason: string;
    summary: string;
    proposed: unknown;
    expiresInHours?: number;
    channel?: 'slack' | 'whatsapp' | 'web';
  },
): Promise<string> {
  const id = newId('hitl');
  const expiresAt = new Date(Date.now() + (input.expiresInHours ?? 24) * 3600 * 1000);
  // A run waits in exactly one place, so it has at most one open task. Opening
  // again while one is open is a no-op; once that task is decided, the next
  // request for a human gets a fresh task instead of silently reusing history.
  const rows = await db.query<{ id: string }>(
    `INSERT INTO hitl_tasks (id, tenant_id, run_id, step_name, reason, summary, proposed, expires_at, channel)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (run_id) WHERE decision IS NULL AND decided_at IS NULL DO NOTHING
     RETURNING id`,
    [
      id,
      input.tenantId,
      input.runId,
      input.stepName ?? null,
      input.reason,
      input.summary.slice(0, 1000),
      JSON.stringify(input.proposed ?? {}),
      expiresAt,
      input.channel ?? 'web',
    ],
  );
  if (rows[0]) return rows[0].id;
  const existing = await db.query<{ id: string }>(
    `SELECT id FROM hitl_tasks
      WHERE run_id = $1 AND decision IS NULL AND decided_at IS NULL`,
    [input.runId],
  );
  if (!existing[0]) {
    throw new Error(`could not open a hitl task for run ${input.runId}: the open task changed concurrently`);
  }
  return existing[0].id;
}

/**
 * The most recent task that `stepName` opened for this run. Scoped to the step
 * on purpose: an approval given to an earlier step (for example a failed
 * extraction) must never be read as the answer to a later gate.
 */
export async function findTaskForRun(
  db: Db,
  tenantId: string,
  runId: string,
  stepName: string,
): Promise<HitlTaskRow | null> {
  const rows = await db.query<HitlTaskRow>(
    `SELECT id, tenant_id, run_id, reason, summary, proposed, decision, decision_payload,
            decided_by, decided_at, expires_at
       FROM hitl_tasks
      WHERE tenant_id = $1 AND run_id = $2 AND step_name = $3
      ORDER BY created_at DESC
      LIMIT 1`,
    [tenantId, runId, stepName],
  );
  return rows[0] ?? null;
}

type DecisionInput = {
  tenantId: string;
  taskId: string;
  decision: 'approve' | 'edit' | 'reject';
  payload?: unknown;
  decidedBy: string;
};

/**
 * Records the decision, releases the run and writes the audit row as one
 * transaction: a decided task whose run never became READY would be a request
 * that silently stops, with nothing left in the queue to show it.
 */
export async function decideTask(db: Db, input: DecisionInput): Promise<{ runId: string; resumed: boolean }> {
  return db.tx((tx) => decideTaskWithin(tx, input));
}

async function decideTaskWithin(
  db: Queryable,
  input: DecisionInput,
): Promise<{ runId: string; resumed: boolean }> {
  const updated = await db.query<{ run_id: string }>(
    `UPDATE hitl_tasks
        SET decision = $3,
            decision_payload = $4,
            decided_by = $5,
            decided_at = now()
      WHERE tenant_id = $1 AND id = $2
        AND decision IS NULL
        AND expires_at > now()
      RETURNING run_id`,
    [
      input.tenantId,
      input.taskId,
      input.decision,
      input.payload === undefined ? null : JSON.stringify(input.payload),
      input.decidedBy,
    ],
  );

  const row = updated[0];
  if (!row) {
    const existing = await db.query<{ decision: string | null; expires_at: Date }>(
      'SELECT decision, expires_at FROM hitl_tasks WHERE tenant_id = $1 AND id = $2',
      [input.tenantId, input.taskId],
    );
    if (existing.length === 0) throw new Error('hitl task not found');
    if (existing[0]!.decision !== null) throw new Error('hitl task already decided');
    throw new Error('hitl task expired');
  }

  // The decision starts the run's retries afresh. `attempt` counts claims, so
  // without this a run that waited for a person had used up part of them.
  const resumed = await db.query<{ id: string }>(
    `UPDATE workflow_runs
        SET status = 'READY', resume_at = NULL, attempt = 0, updated_at = now()
      WHERE id = $1 AND status = 'NEEDS_HUMAN'
      RETURNING id`,
    [row.run_id],
  );

  await db.query(
    `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, object_type, object_id, after, run_id)
     VALUES ($1,$2,'human',$3,'hitl.decided','hitl_task',$4,$5,$6)`,
    [
      newId('aud'),
      input.tenantId,
      input.decidedBy,
      input.taskId,
      JSON.stringify({ decision: input.decision, payload: input.payload ?? null }),
      row.run_id,
    ],
  );

  return { runId: row.run_id, resumed: resumed.length > 0 };
}

/**
 * Gives an expired run back to a person: the run returns to NEEDS_HUMAN with a
 * new task that copies the expired one (same step, reason, summary and
 * proposal) and a fresh deadline. Until 19 November 2026 nothing could leave
 * EXPIRED, and nothing reported it either: the run simply stopped. The
 * `hitl_expired` alert now reports such runs, and this is the way out that
 * does not need SQL (`npm run hitl -- reopen`).
 */
export async function reopenExpired(
  db: Db,
  input: { runId: string; actor: string; expiresInHours?: number },
): Promise<{ taskId: string; tenantId: string } | null> {
  return db.tx(async (tx) => {
    const run = await tx.query<{ id: string; tenant_id: string }>(
      `UPDATE workflow_runs SET status = 'NEEDS_HUMAN', updated_at = now()
        WHERE id = $1 AND status = 'EXPIRED'
        RETURNING id, tenant_id`,
      [input.runId],
    );
    if (!run[0]) return null;
    const last = await tx.query<{ step_name: string | null; reason: string; summary: string; proposed: unknown; channel: string | null }>(
      `SELECT step_name, reason, summary, proposed, channel FROM hitl_tasks
        WHERE run_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [input.runId],
    );
    const previous = last[0];
    if (!previous) throw new Error(`run ${input.runId} is EXPIRED but has no task to reopen`);
    const taskId = newId('hitl');
    await tx.query(
      `INSERT INTO hitl_tasks (id, tenant_id, run_id, step_name, reason, summary, proposed, expires_at, channel)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        taskId,
        run[0].tenant_id,
        input.runId,
        previous.step_name,
        previous.reason,
        previous.summary,
        JSON.stringify(previous.proposed ?? {}),
        new Date(Date.now() + (input.expiresInHours ?? 24) * 3600 * 1000),
        previous.channel ?? 'web',
      ],
    );
    await tx.query(
      `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, object_type, object_id, before, after, run_id)
       VALUES ($1,$2,'human',$3,'hitl.reopened','hitl_task',$4,$5,$6,$7)`,
      [
        newId('aud'),
        run[0].tenant_id,
        input.actor,
        taskId,
        JSON.stringify({ status: 'EXPIRED' }),
        JSON.stringify({ status: 'NEEDS_HUMAN', expires_in_hours: input.expiresInHours ?? 24 }),
        input.runId,
      ],
    );
    return { taskId, tenantId: run[0].tenant_id };
  });
}

/** Expired tasks do not hang forever: the run moves to EXPIRED (design §6). */
export async function expireOverdue(db: Db, now: Date = new Date()): Promise<number> {
  const expired = await db.query<{ run_id: string }>(
    `UPDATE hitl_tasks
        SET decided_by = 'system:expiry',
            decided_at = now(),
            decision_payload = '{"expired": true}'::jsonb
      WHERE decision IS NULL AND decided_at IS NULL AND expires_at <= $1
      RETURNING run_id`,
    [now],
  );
  for (const row of expired) {
    await db.query(
      `UPDATE workflow_runs SET status = 'EXPIRED', updated_at = now()
        WHERE id = $1 AND status = 'NEEDS_HUMAN'`,
      [row.run_id],
    );
  }
  return expired.length;
}

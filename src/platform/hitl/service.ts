import { newId } from '../../shared/ids.ts';
import type { Db } from '../state/db.ts';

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
    reason: string;
    summary: string;
    proposed: unknown;
    expiresInHours?: number;
    channel?: 'slack' | 'whatsapp' | 'web';
  },
): Promise<string> {
  const id = newId('hitl');
  const expiresAt = new Date(Date.now() + (input.expiresInHours ?? 24) * 3600 * 1000);
  const rows = await db.query<{ id: string }>(
    `INSERT INTO hitl_tasks (id, tenant_id, run_id, reason, summary, proposed, expires_at, channel)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (run_id, reason) DO NOTHING
     RETURNING id`,
    [
      id,
      input.tenantId,
      input.runId,
      input.reason,
      input.summary.slice(0, 1000),
      JSON.stringify(input.proposed ?? {}),
      expiresAt,
      input.channel ?? 'web',
    ],
  );
  if (rows[0]) return rows[0].id;
  const existing = await db.query<{ id: string }>(
    'SELECT id FROM hitl_tasks WHERE run_id = $1 AND reason = $2',
    [input.runId, input.reason],
  );
  return existing[0]!.id;
}

export async function findTaskForRun(db: Db, tenantId: string, runId: string): Promise<HitlTaskRow | null> {
  const rows = await db.query<HitlTaskRow>(
    `SELECT id, tenant_id, run_id, reason, summary, proposed, decision, decision_payload,
            decided_by, decided_at, expires_at
       FROM hitl_tasks
      WHERE tenant_id = $1 AND run_id = $2
      ORDER BY created_at DESC
      LIMIT 1`,
    [tenantId, runId],
  );
  return rows[0] ?? null;
}

export async function decideTask(
  db: Db,
  input: {
    tenantId: string;
    taskId: string;
    decision: 'approve' | 'edit' | 'reject';
    payload?: unknown;
    decidedBy: string;
  },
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

  const resumed = await db.query<{ id: string }>(
    `UPDATE workflow_runs
        SET status = 'READY', resume_at = NULL, updated_at = now()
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

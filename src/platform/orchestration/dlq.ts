import { newId } from '../../shared/ids.ts';
import type { Db } from '../state/db.ts';

/**
 * The dead-letter queue as an operator sees it (`npm run dlq`). Until 18
 * November 2026 the runbook's only way to replay a run was hand-written SQL,
 * which is error-prone for the person on call; the chaos tests replayed the DLQ
 * four times. Every replay and close is written to audit_log.
 *
 * An item needs a person while it is neither replayed nor resolved: that is
 * exactly what the `dlq_unresolved` alert counts. A replayed run that fails
 * again lands in the DLQ as a new item.
 */

export type DlqEntry = {
  id: string;
  tenantId: string;
  runId: string | null;
  failureClass: string;
  reason: string;
  createdAt: Date;
  replayCount: number;
};

const RUNNING = ['READY', 'EXECUTING', 'RETRY_SCHEDULED', 'RECEIVED', 'VALIDATING'];

/** Closes replayed items whose run has finished, one way or another. Returns how many. */
export async function settleReplayed(db: Db): Promise<number> {
  const rows = await db.query<{ id: string }>(
    `UPDATE dlq_items d SET resolved_at = now()
       FROM workflow_runs r
      WHERE r.id = d.run_id
        AND d.resolved_at IS NULL
        AND d.replayed_at IS NOT NULL
        AND NOT (r.status = ANY($1::text[]))
      RETURNING d.id`,
    [RUNNING],
  );
  return rows.length;
}

export async function listOpenDlq(db: Db): Promise<DlqEntry[]> {
  const rows = await db.query<{
    id: string;
    tenant_id: string;
    run_id: string | null;
    failure_class: string;
    reason: string;
    created_at: Date;
    replay_count: number;
  }>(
    `SELECT id, tenant_id, run_id, failure_class, reason, created_at, replay_count
       FROM dlq_items
      WHERE resolved_at IS NULL AND replayed_at IS NULL
      ORDER BY created_at`,
  );
  return rows.map((row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    runId: row.run_id,
    failureClass: row.failure_class,
    reason: row.reason,
    createdAt: row.created_at,
    replayCount: row.replay_count,
  }));
}

async function audit(db: Db, entry: DlqEntry, action: string, actor: string, after: Record<string, unknown>): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, object_type, object_id, after, run_id)
     VALUES ($1,$2,'human',$3,$4,'dlq_item',$5,$6,$7)`,
    [newId('aud'), entry.tenantId, actor, action, entry.id, JSON.stringify(after), entry.runId],
  );
}

/**
 * Puts failed runs back in the queue: `target` is a run id, or 'all'. Only a
 * run that is still FAILED_TERMINAL is touched; the worker picks it up from
 * READY and resumes after its last completed step, with all its retries ahead of
 * it again. Returns the replayed run ids.
 */
export async function replayDlq(db: Db, input: { target: string; actor: string }): Promise<string[]> {
  const open = (await listOpenDlq(db)).filter((entry) => entry.runId !== null);
  const chosen = input.target === 'all' ? open : open.filter((entry) => entry.runId === input.target);
  const replayed: string[] = [];
  for (const entry of chosen) {
    const done = await db.tx(async (tx) => {
      const run = await tx.query<{ id: string }>(
        `UPDATE workflow_runs
            SET status = 'READY', attempt = 0, failure_class = NULL, failure_reason = NULL, next_retry_at = NULL, updated_at = now()
          WHERE id = $1 AND status = 'FAILED_TERMINAL'
          RETURNING id`,
        [entry.runId],
      );
      if (!run[0]) return false;
      await tx.query('UPDATE dlq_items SET replayed_at = now(), replay_count = replay_count + 1 WHERE id = $1', [entry.id]);
      await audit(tx, entry, 'dlq.replay', input.actor, { run_status: 'READY' });
      return true;
    });
    if (done) replayed.push(entry.runId!);
  }
  return replayed;
}

/** Closes an item without replaying it, for a run that should not run again. */
export async function closeDlq(db: Db, input: { runId: string; actor: string; reason: string }): Promise<number> {
  const entries = (await listOpenDlq(db)).filter((entry) => entry.runId === input.runId);
  for (const entry of entries) {
    await db.tx(async (tx) => {
      await tx.query('UPDATE dlq_items SET resolved_at = now() WHERE id = $1', [entry.id]);
      await audit(tx, entry, 'dlq.close', input.actor, { reason: input.reason });
    });
  }
  return entries.length;
}

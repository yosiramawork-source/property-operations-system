import { newId } from '../../shared/ids.ts';
import type { Db } from '../state/db.ts';
import type { RunRow, StepOutcome } from './types.ts';

export const RUN_STATUSES = [
  'RECEIVED',
  'VALIDATING',
  'NEEDS_HUMAN',
  'READY',
  'EXECUTING',
  'RETRY_SCHEDULED',
  'COMPLETED',
  'REJECTED',
  'EXPIRED',
  'FAILED_TERMINAL',
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

/** Legal transitions from context/design.md §3.4. Anything else is a bug. */
const LEGAL: Record<RunStatus, readonly RunStatus[]> = {
  RECEIVED: ['VALIDATING', 'REJECTED', 'EXECUTING'],
  VALIDATING: ['READY', 'NEEDS_HUMAN', 'REJECTED', 'RETRY_SCHEDULED', 'FAILED_TERMINAL', 'EXECUTING'],
  NEEDS_HUMAN: ['READY', 'REJECTED', 'EXPIRED', 'EXECUTING'],
  READY: ['EXECUTING'],
  EXECUTING: ['COMPLETED', 'RETRY_SCHEDULED', 'FAILED_TERMINAL', 'NEEDS_HUMAN', 'REJECTED'],
  RETRY_SCHEDULED: ['EXECUTING', 'FAILED_TERMINAL'],
  COMPLETED: [],
  REJECTED: [],
  // NEEDS_HUMAN: an operator reopens the task (hitl/service.ts reopenExpired, 19 November 2026).
  EXPIRED: ['REJECTED', 'NEEDS_HUMAN'],
  FAILED_TERMINAL: ['READY', 'EXECUTING'],
};

export function assertTransition(from: RunStatus, to: RunStatus): void {
  if (!LEGAL[from].includes(to)) {
    throw new Error(`illegal run transition ${from} -> ${to}`);
  }
}

/**
 * Claims one runnable run. The status change happens in the same statement as
 * the claim, so two workers can never process the same run: the loser's
 * subquery simply returns nothing. A run stuck in EXECUTING for over two
 * minutes (worker died) is reclaimable.
 */
export async function claimRun(db: Db): Promise<RunRow | null> {
  const rows = await db.query<RunRow>(
    `UPDATE workflow_runs
        SET status = 'EXECUTING',
            attempt = attempt + 1,
            started_at = COALESCE(started_at, now()),
            updated_at = now(),
            next_retry_at = NULL
      WHERE id = (
        SELECT id FROM workflow_runs
         WHERE (
                 status IN ('RECEIVED','READY','RETRY_SCHEDULED')
                 OR (status = 'EXECUTING' AND updated_at < now() - interval '2 minutes')
               )
           AND (next_retry_at IS NULL OR next_retry_at <= now())
           AND (resume_at IS NULL OR resume_at <= now())
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      RETURNING id, tenant_id, system_key, event_id, status, attempt`,
  );
  return rows[0] ?? null;
}

export async function transitionRun(
  db: Db,
  runId: string,
  from: RunStatus,
  to: RunStatus,
  patch: {
    failureClass?: string | null;
    failureReason?: string | null;
    resumeAt?: Date | null;
    nextRetryAt?: Date | null;
  } = {},
): Promise<void> {
  assertTransition(from, to);
  await db.query(
    `UPDATE workflow_runs
        SET status = $2,
            failure_class = $3,
            failure_reason = $4,
            resume_at = $5,
            next_retry_at = $6,
            updated_at = now(),
            completed_at = CASE WHEN $2 IN ('COMPLETED','REJECTED') THEN now() ELSE completed_at END
      WHERE id = $1`,
    [
      runId,
      to,
      patch.failureClass ?? null,
      patch.failureReason ?? null,
      patch.resumeAt ?? null,
      patch.nextRetryAt ?? null,
    ],
  );
}

export async function loadSuccessfulOutputs(
  db: Db,
  runId: string,
): Promise<Record<string, unknown>> {
  const rows = await db.query<{ step_name: string; output: unknown }>(
    `SELECT DISTINCT ON (step_name) step_name,
            CASE WHEN output ? 'output' THEN output->'output' ELSE output END AS output
       FROM workflow_steps
      WHERE run_id = $1
        AND status = 'succeeded'
        AND (output->>'awaiting') IS DISTINCT FROM 'true'
      ORDER BY step_name, attempt DESC`,
    [runId],
  );
  const outputs: Record<string, unknown> = {};
  for (const row of rows) outputs[row.step_name] = row.output;
  return outputs;
}

export async function startStep(db: Db, runId: string, stepName: string): Promise<number> {
  const rows = await db.query<{ attempt: number }>(
    `SELECT COALESCE(MAX(attempt), 0) AS attempt FROM workflow_steps
      WHERE run_id = $1 AND step_name = $2`,
    [runId, stepName],
  );
  const attempt = Number(rows[0]?.attempt ?? 0) + 1;
  await db.query(
    `INSERT INTO workflow_steps (id, run_id, step_name, attempt, status, started_at)
     VALUES ($1, $2, $3, $4, 'running', now())`,
    [newId('stp'), runId, stepName, attempt],
  );
  return attempt;
}

export async function finishStep(
  db: Db,
  runId: string,
  stepName: string,
  attempt: number,
  outcome: StepOutcome,
): Promise<void> {
  const output =
    outcome.kind === 'wait_human'
      ? { awaiting: true, reason: outcome.reason, output: outcome.output ?? null }
      : { awaiting: false, output: outcome.output ?? null };
  await db.query(
    `UPDATE workflow_steps
        SET status = 'succeeded', finished_at = now(),
            duration_ms = (EXTRACT(EPOCH FROM (now() - started_at)) * 1000)::int,
            output = $4
      WHERE run_id = $1 AND step_name = $2 AND attempt = $3`,
    [runId, stepName, attempt, JSON.stringify(output)],
  );
}

export async function failStep(
  db: Db,
  runId: string,
  stepName: string,
  attempt: number,
  errorClass: string,
  message: string,
): Promise<void> {
  await db.query(
    `UPDATE workflow_steps
        SET status = 'failed', finished_at = now(),
            duration_ms = (EXTRACT(EPOCH FROM (now() - started_at)) * 1000)::int,
            error_class = $4, error_message = $5
      WHERE run_id = $1 AND step_name = $2 AND attempt = $3`,
    [runId, stepName, attempt, errorClass, message.slice(0, 500)],
  );
}

/**
 * How long a run waits before each retry of a transient failure: 30 s, 1, 2,
 * 5 and 10 minutes, about 18 minutes in all. Until 15 December 2026 it was
 * 30/60/120 s, so a network outage of four minutes already sent the email in
 * hand to the DLQ, where a person had to replay it (chaos test S1-C5).
 */
export const RETRY_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000, 300_000, 600_000];

/** The wait before retry number `attempt` (1 is the first), +/- 20% so runs do not retry in step. */
export function backoffMs(attempt: number): number {
  const index = Math.min(Math.max(1, attempt), RETRY_DELAYS_MS.length) - 1;
  const base = RETRY_DELAYS_MS[index]!;
  const jitter = base * 0.2 * (Math.random() * 2 - 1);
  return Math.round(base + jitter);
}

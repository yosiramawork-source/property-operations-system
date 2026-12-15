import { classifyError, errorMessage } from '../../shared/errors.ts';
import { newId } from '../../shared/ids.ts';
import { expireOverdue, openTask } from '../hitl/service.ts';
import { log } from '../observability/logger.ts';
import { beat, workerIdentity } from './heartbeat.ts';
import type { Db } from '../state/db.ts';
import { getTenantContext } from '../tenancy/tenant-context.ts';
import type { Config } from '../config.ts';
import type { LlmProvider } from '../llm/types.ts';
import type { MailSender } from '../adapters/email/smtp-sender.ts';
import type { Pipeline, RunOutcome, RunRow } from './types.ts';
import {
  backoffMs,
  claimRun,
  failStep,
  finishStep,
  loadSuccessfulOutputs,
  startStep,
  transitionRun,
  type RunStatus,
} from './run-state.ts';

export type WorkerDeps = { db: Db; config: Config; llm: LlmProvider; mail: MailSender };

type EventRow = { type: string };

async function auditTransition(
  db: Db,
  row: RunRow,
  from: string,
  to: string,
  detail?: Record<string, unknown>,
): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, object_type, object_id, before, after, run_id)
     VALUES ($1,$2,'system','worker','run.transitioned','workflow_run',$3,$4,$5,$3)`,
    [
      newId('aud'),
      row.tenant_id,
      row.id,
      JSON.stringify({ status: from }),
      JSON.stringify({ status: to, ...(detail ?? {}) }),
    ],
  );
}

/**
 * The pipeline's own expiry for a human task. A configuration that cannot be
 * read is its own alert; here it only means the 24-hour default, because the
 * run must reach a person either way.
 */
async function reviewExpiryHours(deps: WorkerDeps, run: RunRow, pipeline: Pipeline): Promise<number | undefined> {
  if (!pipeline.reviewExpiryHours) return undefined;
  try {
    return await pipeline.reviewExpiryHours(deps.db, run.tenant_id);
  } catch (error) {
    log('warn', 'hitl.expiry_default_used', { run_id: run.id, system_key: run.system_key, error: errorMessage(error) });
    return undefined;
  }
}

async function parkForHuman(
  deps: WorkerDeps,
  run: RunRow,
  pipeline: Pipeline,
  stepName: string,
  reason: string,
  summary: string,
  proposed: unknown,
): Promise<void> {
  await openTask(deps.db, {
    tenantId: run.tenant_id,
    runId: run.id,
    stepName,
    reason,
    summary,
    proposed,
    expiresInHours: await reviewExpiryHours(deps, run, pipeline),
  });
  await transitionRun(deps.db, run.id, 'EXECUTING', 'NEEDS_HUMAN');
  await auditTransition(deps.db, run, 'EXECUTING', 'NEEDS_HUMAN', { reason });
}

async function quarantine(deps: WorkerDeps, run: RunRow, errorClass: string, message: string): Promise<void> {
  await deps.db.query(
    `INSERT INTO dlq_items (id, tenant_id, run_id, failure_class, payload, reason)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      newId('dlq'),
      run.tenant_id,
      run.id,
      errorClass,
      JSON.stringify({ run_id: run.id, event_id: run.event_id }),
      message.slice(0, 1000),
    ],
  );
  await transitionRun(deps.db, run.id, 'EXECUTING', 'FAILED_TERMINAL', {
    failureClass: errorClass,
    failureReason: message.slice(0, 500),
  });
  await auditTransition(deps.db, run, 'EXECUTING', 'FAILED_TERMINAL', { error_class: errorClass });
}

async function scheduleRetry(
  deps: WorkerDeps,
  run: RunRow,
  errorClass: string,
  message: string,
  attempt: number,
): Promise<void> {
  const nextRetryAt = new Date(Date.now() + backoffMs(attempt));
  await transitionRun(deps.db, run.id, 'EXECUTING', 'RETRY_SCHEDULED', {
    failureClass: errorClass,
    failureReason: message.slice(0, 500),
    nextRetryAt,
  });
  await auditTransition(deps.db, run, 'EXECUTING', 'RETRY_SCHEDULED', { next_retry_at: nextRetryAt.toISOString() });
}

async function processRun(deps: WorkerDeps, run: RunRow, pipelines: Pipeline[]): Promise<RunOutcome> {
  const stepsRun: string[] = [];
  const tenant = await getTenantContext(deps.db, run.tenant_id, run.system_key);

  if (!tenant) {
    await quarantine(deps, run, 'permanent', `tenant ${run.tenant_id} is missing or paused`);
    return { runId: run.id, status: 'FAILED_TERMINAL', stepsRun };
  }

  const eventRows = run.event_id
    ? await deps.db.query<EventRow>('SELECT type FROM events WHERE id = $1', [run.event_id])
    : [];
  const eventType = eventRows[0]?.type;
  const pipeline = pipelines.find((candidate) => candidate.eventType === eventType);
  if (!pipeline) {
    await quarantine(deps, run, 'permanent', `no pipeline registered for event type ${eventType ?? '(none)'}`);
    return { runId: run.id, status: 'FAILED_TERMINAL', stepsRun };
  }

  await auditTransition(deps.db, run, 'CLAIMED', 'EXECUTING', { event_type: eventType });
  const outputs = await loadSuccessfulOutputs(deps.db, run.id);

  for (const step of pipeline.steps) {
    if (step.name in outputs) continue;

    const attempt = await startStep(deps.db, run.id, step.name);
    stepsRun.push(step.name);
    try {
      const outcome = await step.run({
        db: deps.db,
        config: deps.config,
        tenant,
        llm: deps.llm,
        mail: deps.mail,
        runId: run.id,
        eventId: run.event_id,
        stepName: step.name,
        attempt,
        outputs,
      });
      await finishStep(deps.db, run.id, step.name, attempt, outcome);
      if (outcome.kind === 'continue') {
        outputs[step.name] = outcome.output;
        continue;
      }
      if (outcome.kind === 'wait_human') {
        await parkForHuman(deps, run, pipeline, step.name, outcome.reason, outcome.summary, outcome.proposed);
        return { runId: run.id, status: 'NEEDS_HUMAN', stepsRun };
      }
      if (outcome.kind === 'reject') {
        await transitionRun(deps.db, run.id, 'EXECUTING', 'REJECTED', { failureReason: outcome.reason });
        await auditTransition(deps.db, run, 'EXECUTING', 'REJECTED', { reason: outcome.reason });
        return { runId: run.id, status: 'REJECTED', stepsRun };
      }
      await transitionRun(deps.db, run.id, 'EXECUTING', 'COMPLETED');
      await auditTransition(deps.db, run, 'EXECUTING', 'COMPLETED');
      return { runId: run.id, status: 'COMPLETED', stepsRun };
    } catch (error) {
      const errorClass = classifyError(error);
      const message = errorMessage(error);
      await failStep(deps.db, run.id, step.name, attempt, errorClass, message);

      if (errorClass === 'transient') {
        if (run.attempt <= tenant.limits.maxRetries) {
          await scheduleRetry(deps, run, errorClass, message, run.attempt);
          return { runId: run.id, status: 'RETRY_SCHEDULED', stepsRun };
        }
        await quarantine(deps, run, errorClass, message);
        return { runId: run.id, status: 'FAILED_TERMINAL', stepsRun };
      }

      if (errorClass === 'auth') {
        if (run.attempt <= 1) {
          await scheduleRetry(deps, run, errorClass, message, run.attempt);
          return { runId: run.id, status: 'RETRY_SCHEDULED', stepsRun };
        }
        await quarantine(deps, run, errorClass, message);
        return { runId: run.id, status: 'FAILED_TERMINAL', stepsRun };
      }

      if (errorClass === 'validation' || errorClass === 'business_rule') {
        await parkForHuman(
          deps,
          run,
          pipeline,
          step.name,
          errorClass === 'validation' ? 'low_confidence' : 'rule_conflict',
          `${step.name}: ${message}`,
          { step: step.name },
        );
        return { runId: run.id, status: 'NEEDS_HUMAN', stepsRun };
      }

      await quarantine(deps, run, errorClass, message);
      return { runId: run.id, status: 'FAILED_TERMINAL', stepsRun };
    }
  }

  await transitionRun(deps.db, run.id, 'EXECUTING', 'COMPLETED');
  await auditTransition(deps.db, run, 'EXECUTING', 'COMPLETED', { steps: pipeline.steps.length });
  return { runId: run.id, status: 'COMPLETED', stepsRun };
}

/**
 * Processes every runnable run, at most `limit` of them.
 *
 * `shouldStop` is asked before each new run is claimed. A worker told to stop
 * finishes the run in hand and claims nothing more, so a stop (Ctrl+C, a
 * deploy, `docker stop`) waits for one run, not a batch of twenty, and is not
 * cut off by a hard kill halfway through sending an email. A hard kill inside
 * an SMTP send can still deliver that email twice (with the same Message-ID):
 * found by the chaos tests of 18 November 2026.
 */
export async function runOnce(
  deps: WorkerDeps,
  pipelines: Pipeline[],
  options: { limit?: number; workerId?: string; shouldStop?: () => boolean } = {},
): Promise<RunOutcome[]> {
  const limit = options.limit ?? 10;
  const outcomes: RunOutcome[] = [];
  await beat(deps.db, options.workerId ?? workerIdentity());
  for (let index = 0; index < limit; index += 1) {
    if (options.shouldStop?.()) break;
    const run = await claimRun(deps.db);
    if (!run) break;
    outcomes.push(await processRun(deps, run, pipelines));
  }
  await expireOverdue(deps.db);
  return outcomes;
}

export type { RunStatus };

/**
 * How long the worker waits before its next tick. After a failed tick (the
 * database is down, for instance) the wait doubles up to `maxMs`, instead of
 * retrying, and logging, every two seconds: chaos test C4 (18 November 2026)
 * produced 136 identical error lines in a five-minute outage.
 */
export function nextTickDelayMs(consecutiveFailures: number, baseMs: number, maxMs: number = 60_000): number {
  if (consecutiveFailures <= 0) return baseMs;
  return Math.min(baseMs * 2 ** consecutiveFailures, maxMs);
}

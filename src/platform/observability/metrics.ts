import type { NotificationTable } from '../notifications/send-once.ts';
import type { Db } from '../state/db.ts';
import { lastBeat } from '../orchestration/heartbeat.ts';
import { MAILBOX_UNREACHABLE_MINUTES, POLLER_STALE_MINUTES, pollerStatus } from './poller-status.ts';

export type Kpi = {
  received: number;
  autoTriageRatio: number;
  hitlOpen: number;
  duplicateCandidates: number;
  duplicatesPrevented: number;
  needsInfoRatio: number;
  touchesPerRequest: number;
  firstResponseP95Seconds: number | null;
  resolutionMedianHours: number | null;
};

type Row = {
  received: string;
  auto_triage: string;
  needs_info: string;
  hitl_open: string;
  duplicate_candidates: string;
  duplicates_prevented: string;
  touches: string;
  p95_seconds: string | null;
  median_hours: string | null;
};

/**
 * Business numbers, never raw payload (context/design.md §7). Every figure is
 * computed from rows that already exist; nothing is estimated.
 */
export async function kpi(
  db: Db,
  input: { tenantId: string; from: Date; to: Date },
): Promise<Kpi> {
  const rows = await db.query<Row>(
    `WITH scoped AS (
       SELECT * FROM s1_requests
        WHERE tenant_id = $1 AND opened_at >= $2 AND opened_at < $3
     )
     SELECT
       (SELECT count(*) FROM scoped)::text AS received,
       (SELECT count(*) FROM scoped r
          WHERE r.status IN ('triage_ready','awaiting_assignment','assigned','in_progress','resolved','closed')
            AND NOT EXISTS (SELECT 1 FROM hitl_tasks h WHERE h.run_id = r.run_id))::text AS auto_triage,
       (SELECT count(*) FROM scoped WHERE status = 'needs_info')::text AS needs_info,
       (SELECT count(*) FROM hitl_tasks
          WHERE tenant_id = $1 AND decision IS NULL AND decided_at IS NULL AND expires_at > now())::text AS hitl_open,
       (SELECT count(*) FROM s1_request_events e
          JOIN scoped r ON r.id = e.request_id
         WHERE e.event_type = 'duplicate_flagged')::text AS duplicate_candidates,
       (SELECT count(*) FROM s1_duplicate_links l
          JOIN scoped r ON r.id = l.request_id
         WHERE l.decision = 'merged')::text AS duplicates_prevented,
       (SELECT count(*) FROM s1_request_events e
          JOIN scoped r ON r.id = e.request_id
         WHERE e.actor_type = 'human')::text AS touches,
       (SELECT percentile_cont(0.95) WITHIN GROUP (
                 ORDER BY EXTRACT(EPOCH FROM (first_response_at - opened_at)))
          FROM scoped WHERE first_response_at IS NOT NULL)::text AS p95_seconds,
       (SELECT percentile_cont(0.5) WITHIN GROUP (
                 ORDER BY EXTRACT(EPOCH FROM (closed_at - opened_at)) / 3600)
          FROM scoped WHERE closed_at IS NOT NULL)::text AS median_hours`,
    [input.tenantId, input.from, input.to],
  );

  const row = rows[0]!;
  const received = Number(row.received);
  const autoTriage = Number(row.auto_triage);
  return {
    received,
    autoTriageRatio: received === 0 ? 0 : Number((autoTriage / received).toFixed(3)),
    hitlOpen: Number(row.hitl_open),
    duplicateCandidates: Number(row.duplicate_candidates),
    duplicatesPrevented: Number(row.duplicates_prevented),
    needsInfoRatio: received === 0 ? 0 : Number((Number(row.needs_info) / received).toFixed(3)),
    touchesPerRequest: received === 0 ? 0 : Number((Number(row.touches) / received).toFixed(2)),
    firstResponseP95Seconds: row.p95_seconds === null ? null : Number(row.p95_seconds),
    resolutionMedianHours: row.median_hours === null ? null : Number(row.median_hours),
  };
}

export type Alert = { code: string; severity: 'warn' | 'critical'; detail: string };

export type AlertOptions = {
  /**
   * The notification tables the registered systems declare
   * (`notificationTablesOf(SYSTEMS)`). The platform does not import systems,
   * so the caller passes them in; without them no failed-email rate is computed.
   */
  notificationTables?: readonly { systemKey: string; table: NotificationTable }[];
};

/**
 * The four alerts required by systems/s1-maintenance/context/design.md §10,
 * plus the platform ones: unresolved DLQ items and a stale worker.
 */
export async function checkAlerts(db: Db, now: Date = new Date(), options: AlertOptions = {}): Promise<Alert[]> {
  const alerts: Alert[] = [];

  const properties = await db.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM s1_properties WHERE is_active = true',
  );
  if (Number(properties[0]!.count) === 0) {
    alerts.push({
      code: 'master_property_empty',
      severity: 'critical',
      detail: 'no active property records: matching cannot run',
    });
  }

  const backlog = await db.query<{ open: string; oldest_hours: string | null }>(
    `SELECT count(*)::text AS open,
            EXTRACT(EPOCH FROM (now() - min(created_at))) / 3600 AS oldest_hours
       FROM hitl_tasks
      WHERE decision IS NULL AND decided_at IS NULL AND expires_at > now()`,
  );
  const open = Number(backlog[0]!.open);
  const oldestHours = backlog[0]!.oldest_hours === null ? 0 : Number(backlog[0]!.oldest_hours);
  if (open > 10 && oldestHours > 4) {
    alerts.push({
      code: 'hitl_backlog',
      severity: 'warn',
      detail: `${open} open tasks, oldest ${oldestHours.toFixed(1)}h`,
    });
  }

  // Every system's outgoing email, not only S1's (ADR-0017 item 1): until
  // 13 December 2026 a mass failure of S3 replies raised nothing. The rate is
  // per system, with the same threshold; one alert names every system over it.
  const failing: string[] = [];
  for (const { systemKey, table } of options.notificationTables ?? []) {
    const notifications = await db.query<{ attempts: string; failures: string }>(
      `SELECT count(*)::text AS attempts,
              count(*) FILTER (WHERE status IN ('failed','undeliverable'))::text AS failures
         FROM ${table.table}
        WHERE created_at >= $1::timestamptz - interval '1 hour'`,
      [now],
    );
    const attempts = Number(notifications[0]!.attempts);
    const failures = Number(notifications[0]!.failures);
    if (attempts >= 10 && failures / attempts > 0.05) failing.push(`${systemKey}: ${failures}/${attempts}`);
  }
  if (failing.length > 0) {
    alerts.push({
      code: 'notification_failure_rate',
      severity: 'critical',
      detail: `notifications failed in the last hour (${failing.join('; ')})`,
    });
  }

  const emergencies = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM s1_requests
      WHERE urgency = 'emergency'
        AND first_response_at IS NULL
        AND opened_at < $1::timestamptz - interval '5 minutes'`,
    [now],
  );
  if (Number(emergencies[0]!.count) > 0) {
    alerts.push({
      code: 'emergency_unanswered',
      severity: 'critical',
      detail: `${emergencies[0]!.count} emergency request(s) without an outbound reply after 5 minutes`,
    });
  }

  // Layer 2 (context/design.md §7): a run that failed for good is a request
  // nobody is handling. It stays reported until someone replays or resolves it.
  const dead = await db.query<{ count: string; oldest_hours: string | null }>(
    `SELECT count(*)::text AS count,
            EXTRACT(EPOCH FROM (now() - min(created_at))) / 3600 AS oldest_hours
       FROM dlq_items
      WHERE resolved_at IS NULL AND replayed_at IS NULL`,
  );
  const deadCount = Number(dead[0]!.count);
  if (deadCount > 0) {
    alerts.push({
      code: 'dlq_unresolved',
      severity: 'critical',
      detail: `${deadCount} failed run(s) waiting in the DLQ, oldest ${Number(dead[0]!.oldest_hours ?? 0).toFixed(1)}h`,
    });
  }

  // A human task ran out of time: the run stops at EXPIRED and nothing picks it
  // up again. Before 19 November 2026 this was silent (found while specifying
  // S2, whose review tasks last seven days). Cleared by reopening the task
  // (`npm run hitl -- reopen`) and deciding it.
  const expired = await db.query<{ count: string; oldest_hours: string | null }>(
    `SELECT count(*)::text AS count,
            EXTRACT(EPOCH FROM ($1::timestamptz - min(updated_at))) / 3600 AS oldest_hours
       FROM workflow_runs
      WHERE status = 'EXPIRED'`,
    [now],
  );
  const expiredCount = Number(expired[0]!.count);
  if (expiredCount > 0) {
    alerts.push({
      code: 'hitl_expired',
      severity: 'critical',
      detail:
        `${expiredCount} run(s) stopped because nobody decided in time, oldest ${Number(expired[0]!.oldest_hours ?? 0).toFixed(1)}h; ` +
        'list them with npm run hitl -- expired, then reopen and decide',
    });
  }

  // Layer 3: work is waiting and nobody is picking it up. A run that sleeps on
  // purpose until `resume_at` (an S4 reminder, days ahead) is not waiting yet
  // (ADR-0017 item 7); it counts from the moment it is due.
  const pending = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM workflow_runs
      WHERE status IN ('RECEIVED','READY')
        AND COALESCE(resume_at, created_at) < $1::timestamptz - interval '2 minutes'`,
    [now],
  );
  const pendingCount = Number(pending[0]!.count);
  if (pendingCount > 0) {
    const heartbeat = await lastBeat(db);
    const stale = heartbeat === null || heartbeat.age_seconds > 300;
    if (stale) {
      alerts.push({
        code: 'worker_stale',
        severity: 'critical',
        detail:
          heartbeat === null
            ? `${pendingCount} run(s) waiting and no worker heartbeat has ever been recorded`
            : `${pendingCount} run(s) waiting; last heartbeat ${Math.round(heartbeat.age_seconds)}s ago`,
      });
    }
  }

  // Layer 0: is the mailbox read at all? Everything above is computed from what
  // reached the database, so a mailbox that cannot be read looks like a quiet
  // day (chaos test C6, 18 November 2026). Only mailboxes a poller has ever
  // reported on are checked.
  for (const status of await pollerStatus(db, now)) {
    if (status.attempt_age_minutes > POLLER_STALE_MINUTES) {
      alerts.push({
        code: 'poller_stale',
        severity: 'critical',
        detail: `nothing has tried to read ${status.mailbox} for ${Math.round(status.attempt_age_minutes)} min: the poller is not running`,
      });
    } else if (status.success_age_minutes === null || status.success_age_minutes > MAILBOX_UNREACHABLE_MINUTES) {
      const since = status.success_age_minutes === null ? 'ever' : `${Math.round(status.success_age_minutes)} min`;
      alerts.push({
        code: 'mailbox_unreachable',
        severity: 'critical',
        detail: `${status.mailbox} could not be read for ${since}; last error: ${status.last_error ?? 'unknown'}`,
      });
    }
  }

  return alerts;
}

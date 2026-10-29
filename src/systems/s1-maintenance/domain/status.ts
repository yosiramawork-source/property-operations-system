import type { Db } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';

/**
 * `MR-2026-0001`. A counter row per tenant per year, incremented with an
 * atomic upsert, so two concurrent requests can never receive the same code
 * (docs/plans/s1-maintenance-email-mvp.md §1.3).
 */
export async function nextReferenceCode(db: Db, tenantId: string, now: Date = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  const rows = await db.query<{ last_value: number }>(
    `INSERT INTO s1_reference_counters (tenant_id, year, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (tenant_id, year)
     DO UPDATE SET last_value = s1_reference_counters.last_value + 1
     RETURNING last_value`,
    [tenantId, year],
  );
  const value = rows[0]!.last_value;
  return `MR-${year}-${String(value).padStart(4, '0')}`;
}

export type RequestStatus =
  | 'new'
  | 'needs_info'
  | 'triage_ready'
  | 'awaiting_assignment'
  | 'assigned'
  | 'in_progress'
  | 'resolved'
  | 'closed'
  | 'duplicate'
  | 'rejected'
  | 'cancelled';

/** design §1.1. Automation stops at `triage_ready`; everything after is human. */
const LEGAL: Record<RequestStatus, readonly RequestStatus[]> = {
  new: ['needs_info', 'triage_ready', 'rejected', 'duplicate', 'cancelled'],
  needs_info: ['triage_ready', 'rejected', 'duplicate', 'cancelled'],
  triage_ready: ['awaiting_assignment', 'assigned', 'rejected', 'duplicate', 'cancelled'],
  awaiting_assignment: ['assigned', 'cancelled'],
  assigned: ['in_progress', 'resolved', 'cancelled'],
  in_progress: ['resolved', 'cancelled'],
  resolved: ['closed', 'in_progress'],
  closed: [],
  duplicate: [],
  rejected: [],
  cancelled: [],
};

export function assertRequestTransition(from: RequestStatus, to: RequestStatus): void {
  if (!LEGAL[from].includes(to)) throw new Error(`illegal request transition ${from} -> ${to}`);
}

export async function changeRequestStatus(
  db: Db,
  input: {
    tenantId: string;
    requestId: string;
    from: RequestStatus;
    to: RequestStatus;
    actorType: 'system' | 'human';
    actorId?: string | null;
    reason?: string | null;
  },
): Promise<void> {
  assertRequestTransition(input.from, input.to);
  await db.query(
    `UPDATE s1_requests SET status = $3, updated_at = now(),
            closed_at = CASE WHEN $3 IN ('closed','rejected','cancelled') THEN now() ELSE closed_at END
      WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.requestId, input.to],
  );
  await db.query(
    `INSERT INTO s1_request_events (id, tenant_id, request_id, event_type, actor_type, actor_id, reason, payload)
     VALUES ($1,$2,$3,'status_changed',$4,$5,$6,$7)`,
    [
      newId('s1evt'),
      input.tenantId,
      input.requestId,
      input.actorType,
      input.actorId ?? null,
      input.reason ?? null,
      JSON.stringify({ from: input.from, to: input.to }),
    ],
  );
}

export async function addTimelineEvent(
  db: Db,
  input: {
    tenantId: string;
    requestId: string;
    eventType:
      | 'received'
      | 'extracted'
      | 'property_matched'
      | 'urgency_raised'
      | 'duplicate_flagged'
      | 'status_changed'
      | 'notified'
      | 'assigned'
      | 'note_added'
      | 'closed';
    actorType: 'system' | 'human';
    actorId?: string | null;
    reason?: string | null;
    payload?: unknown;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO s1_request_events (id, tenant_id, request_id, event_type, actor_type, actor_id, reason, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      newId('s1evt'),
      input.tenantId,
      input.requestId,
      input.eventType,
      input.actorType,
      input.actorId ?? null,
      input.reason ?? null,
      input.payload === undefined ? null : JSON.stringify(input.payload),
    ],
  );
}

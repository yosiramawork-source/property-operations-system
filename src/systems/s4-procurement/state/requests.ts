/**
 * Reference numbers and the work handed to the worker (design §3, §4.1).
 * Every button that results in an email changes the domain state, writes the
 * timeline, and creates an event plus a `RECEIVED` run in one transaction;
 * the worker sends. `events` is unique per (tenant, source, external_id), so
 * a button pressed five times makes one run.
 */
import type { Queryable } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';
import { S4_EMAIL_EVENT, S4_REMINDER_EVENT, S4_SYSTEM_KEY } from '../system-key.ts';

/** The next number of a kind in a year, per tenant, without gaps under concurrency (row lock of the upsert). */
export async function nextReference(db: Queryable, tenantId: string, kind: 'rfq' | 'po', year: number): Promise<number> {
  const rows = await db.query<{ last_value: number }>(
    `INSERT INTO s4_reference_counters (tenant_id, kind, year, last_value) VALUES ($1, $2, $3, 1)
     ON CONFLICT (tenant_id, kind, year) DO UPDATE SET last_value = s4_reference_counters.last_value + 1
     RETURNING last_value`,
    [tenantId, kind, year],
  );
  return rows[0]!.last_value;
}

/** What one `procurement.email.requested` event asks the worker to send. */
export type EmailRequest =
  | { template: 'rfq_invite'; rfq_id: string; requested_by: string }
  | { template: 'rfq_closed'; rfq_id: string; requested_by: string }
  | { template: 'po_issue'; purchase_order_id: string; requested_by: string }
  | { template: 'po_cancel'; purchase_order_id: string; requested_by: string };

/** The reminder event's payload: the deadline it was scheduled for (design §4.1 condition 1). */
export type ReminderRequest = { rfq_id: string; deadline_at: string };

async function createEventWithRun(
  db: Queryable,
  input: { tenantId: string; source: 'manual' | 'schedule'; type: string; externalId: string; payload: unknown; resumeAt?: Date | null },
): Promise<{ created: boolean; eventId: string; runId: string | null }> {
  const eventId = newId('evt');
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO events (id, tenant_id, source, type, schema_version, external_id, occurred_at, payload)
     VALUES ($1, $2, $3, $4, 1, $5, now(), $6)
     ON CONFLICT (tenant_id, source, external_id) DO NOTHING
     RETURNING id`,
    [eventId, input.tenantId, input.source, input.type, input.externalId, JSON.stringify(input.payload)],
  );
  if (inserted.length === 0) {
    const existing = await db.query<{ id: string; run_id: string | null }>(
      `SELECT e.id, r.id AS run_id FROM events e LEFT JOIN workflow_runs r ON r.event_id = e.id
        WHERE e.tenant_id = $1 AND e.source = $2 AND e.external_id = $3`,
      [input.tenantId, input.source, input.externalId],
    );
    return { created: false, eventId: existing[0]!.id, runId: existing[0]!.run_id };
  }
  const runId = newId('run');
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, event_id, status, resume_at) VALUES ($1, $2, $3, $4, 'RECEIVED', $5)`, [
    runId,
    input.tenantId,
    S4_SYSTEM_KEY,
    eventId,
    input.resumeAt ?? null,
  ]);
  return { created: true, eventId, runId };
}

/** `<object id>#<action>`: one run per button and object (design §3). */
export async function requestEmail(
  db: Queryable,
  tenantId: string,
  externalId: string,
  request: EmailRequest,
): Promise<{ created: boolean; eventId: string; runId: string | null }> {
  return createEventWithRun(db, { tenantId, source: 'manual', type: S4_EMAIL_EVENT, externalId, payload: request });
}

/** One reminder per request and deadline, sleeping until `resumeAt` (design §4.1). */
export async function scheduleReminderRun(
  db: Queryable,
  input: { tenantId: string; rfqId: string; deadlineAt: Date; resumeAt: Date },
): Promise<{ created: boolean; eventId: string; runId: string | null }> {
  const request: ReminderRequest = { rfq_id: input.rfqId, deadline_at: input.deadlineAt.toISOString() };
  return createEventWithRun(db, {
    tenantId: input.tenantId,
    source: 'schedule',
    type: S4_REMINDER_EVENT,
    externalId: `${input.rfqId}#reminder#${input.deadlineAt.toISOString()}`,
    payload: request,
    resumeAt: input.resumeAt,
  });
}

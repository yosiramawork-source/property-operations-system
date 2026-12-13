/**
 * Requests for quotes: draft, send, extend (design §2–§4). Every rule a
 * person can break is checked here first, so they get a sentence instead of
 * a constraint name; the guards that matter most are also constraints.
 */
import type { Db, Queryable } from '../../../platform/state/db.ts';
import { isOwnAddress } from '../../../platform/adapters/email/addresses.ts';
import { isUniqueViolation } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import { invitationCode, rfqCode, suffixAt } from '../domain/codes.ts';
import type { S4Config } from '../domain/config.ts';
import { deadlineProblem, quoteEligibility, reminderAt } from '../domain/eligibility.ts';
import { scopeProblems, vendorAddressProblem } from '../domain/guards.ts';
import type { PropertySnapshot } from '../domain/templates.ts';
import { readProperty, readVendor, readWorkOrder, type WorkOrderRow } from './contracts.ts';
import { addS4Event } from './events.ts';
import { nextReference, requestEmail, scheduleReminderRun } from './requests.ts';

export type Refusal = { ok: false; status: number; code: string; message: string };
export const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

export type RfqRow = {
  id: string;
  tenant_id: string;
  reference_code: string;
  work_order_id: string;
  request_id: string;
  request_reference: string;
  work_order_snapshot: Record<string, unknown>;
  property_snapshot: PropertySnapshot | null;
  scope_text: string;
  status: string;
  deadline_at: Date | null;
  opened_at: Date | null;
  completed_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  created_by: string;
  opened_by: string | null;
  created_at: Date;
};

export type InvitationRow = {
  id: string;
  rfq_id: string;
  vendor_id: string;
  vendor_name: string;
  vendor_email: string;
  suffix: string;
  code: string;
  status: string;
  sent_at: Date | null;
  first_reply_at: Date | null;
};

export async function loadRfq(db: Queryable, tenantId: string, rfqId: string, options: { lock?: boolean } = {}): Promise<RfqRow | null> {
  const rows = await db.query<RfqRow>(`SELECT * FROM s4_rfqs WHERE tenant_id = $1 AND id = $2${options.lock ? ' FOR UPDATE' : ''}`, [tenantId, rfqId]);
  return rows[0] ?? null;
}

export async function invitationsOf(db: Queryable, tenantId: string, rfqId: string): Promise<InvitationRow[]> {
  return db.query<InvitationRow>(
    `SELECT id, rfq_id, vendor_id, vendor_name, vendor_email, suffix, code, status, sent_at, first_reply_at
       FROM s4_rfq_vendors WHERE tenant_id = $1 AND rfq_id = $2 ORDER BY suffix`,
    [tenantId, rfqId],
  );
}

export async function hasActivePo(db: Queryable, tenantId: string, rfqId: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM s4_purchase_orders WHERE tenant_id = $1 AND rfq_id = $2 AND status IN ('pending_approval','approved','sent','accepted') LIMIT 1`,
    [tenantId, rfqId],
  );
  return rows.length > 0;
}

const ELIGIBILITY_MESSAGE: Record<string, string> = {
  work_order_closed: 'the work order is completed or cancelled in S1',
  request_not_waiting: 'the request in S1 is no longer waiting for a vendor',
  already_assigned: 'someone is already assigned in S1',
  emergency: 'this is an emergency: assign a vendor directly in S1',
};

const SCOPE_MESSAGE: Record<string, string> = {
  too_short: 'the scope of work needs at least 20 characters',
  too_long: 'the scope of work may have at most 4000 characters',
  email_address: 'the scope of work contains an email address; vendors must not receive tenant data',
  phone_number: 'the scope of work contains a phone number; vendors must not receive tenant data',
};

const ADDRESS_MESSAGE: Record<string, string> = {
  invalid: 'is not an email address',
  own_address: 'is one of our own addresses',
  no_reply: 'is a no-reply address',
  duplicate: 'is already invited in this request',
};

function workOrderSnapshot(row: WorkOrderRow): Record<string, unknown> {
  return {
    request_id: row.request_id,
    reference_code: row.reference_code,
    request_status: row.request_status,
    property_id: row.property_id,
    property_label: row.property_label,
    unit_reference: row.unit_reference,
    work_order_id: row.work_order_id,
    work_order_status: row.work_order_status,
    issue_category: row.issue_category,
    urgency: row.urgency,
  };
}

export type DraftInput = {
  tenantId: string;
  workOrderId: string;
  scope: string;
  vendors: readonly { vendorId: string; email: string }[];
  actor: string;
  ownAddresses: readonly string[];
  now?: Date;
};

/** A draft request with 1–3 invitations (design §2). Nothing is sent. */
export async function createRfqDraft(db: Db, input: DraftInput): Promise<{ ok: true; rfqId: string; code: string } | Refusal> {
  const scope = input.scope.trim();
  const problems = scopeProblems(scope);
  if (problems.length > 0) return refuse(400, 'invalid_scope', problems.map((p) => SCOPE_MESSAGE[p]).join('; '));
  if (input.vendors.length < 1 || input.vendors.length > 3) return refuse(400, 'invalid_vendors', 'choose one to three vendors');

  const workOrder = await readWorkOrder(db, input.tenantId, input.workOrderId);
  if (!workOrder) return refuse(404, 'not_found', 'work order not found');
  const eligible = quoteEligibility(workOrder);
  if (!eligible.ok) return refuse(409, eligible.reason, ELIGIBILITY_MESSAGE[eligible.reason]!);

  const chosen: { vendorId: string; name: string; email: string }[] = [];
  for (const pick of input.vendors) {
    const email = pick.email.trim().toLowerCase();
    const vendor = await readVendor(db, input.tenantId, pick.vendorId);
    if (!vendor || !vendor.is_active) return refuse(400, 'invalid_vendors', `vendor ${pick.vendorId} is not an active vendor in S2`);
    if (chosen.some((c) => c.vendorId === vendor.vendor_id)) return refuse(400, 'invalid_vendors', `${vendor.name} is chosen twice`);
    if (!vendor.emails.includes(email)) return refuse(400, 'invalid_vendors', `${email} is not an address of ${vendor.name} in S2`);
    const problem = isOwnAddress(email, input.ownAddresses)
      ? 'own_address'
      : vendorAddressProblem(email, { ownAddresses: input.ownAddresses, invitedAddresses: chosen.map((c) => c.email) });
    if (problem) return refuse(400, 'invalid_vendors', `${email} ${ADDRESS_MESSAGE[problem]}`);
    chosen.push({ vendorId: vendor.vendor_id, name: vendor.name, email });
  }

  const property = workOrder.property_id ? await readProperty(db, input.tenantId, workOrder.property_id) : null;
  const propertySnapshot: PropertySnapshot | null = property
    ? { label: property.label, address_line1: property.address_line1, city: property.city, unit_reference: property.unit_reference }
    : null;
  const year = (input.now ?? new Date()).getUTCFullYear();
  try {
    return await db.tx(async (tx) => {
      const existing = await tx.query<{ id: string; reference_code: string }>(
        `SELECT id, reference_code FROM s4_rfqs WHERE tenant_id = $1 AND work_order_id = $2 AND status <> 'cancelled'`,
        [input.tenantId, input.workOrderId],
      );
      if (existing[0]) return refuse(409, 'rfq_exists', `this work order already has ${existing[0].reference_code}`);
      const code = rfqCode(year, await nextReference(tx, input.tenantId, 'rfq', year));
      const rfqId = newId('s4rfq');
      await tx.query(
        `INSERT INTO s4_rfqs (id, tenant_id, reference_code, work_order_id, request_id, request_reference, work_order_snapshot,
                              property_snapshot, scope_text, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',$10)`,
        [
          rfqId,
          input.tenantId,
          code,
          workOrder.work_order_id,
          workOrder.request_id,
          workOrder.reference_code,
          JSON.stringify(workOrderSnapshot(workOrder)),
          propertySnapshot ? JSON.stringify(propertySnapshot) : null,
          scope,
          input.actor,
        ],
      );
      for (const [index, vendor] of chosen.entries()) {
        const suffix = suffixAt(index);
        await tx.query(
          `INSERT INTO s4_rfq_vendors (id, tenant_id, rfq_id, vendor_id, vendor_name, vendor_email, suffix, code, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft')`,
          [newId('s4inv'), input.tenantId, rfqId, vendor.vendorId, vendor.name, vendor.email, suffix, invitationCode(code, suffix)],
        );
      }
      await addS4Event(tx, {
        tenantId: input.tenantId,
        rfqId,
        eventType: 'rfq_created',
        actorType: 'human',
        actorId: input.actor,
        payload: { work_order_id: workOrder.work_order_id, request_reference: workOrder.reference_code, vendors: chosen.map((c) => c.vendorId) },
      });
      return { ok: true as const, rfqId, code };
    });
  } catch (error) {
    if (isUniqueViolation(error, 's4_rfqs_one_per_work_order')) return refuse(409, 'rfq_exists', 'this work order already has a request for quotes');
    throw error;
  }
}

/** A reminder for the deadline, or the reason there is none (design §4.1). */
async function scheduleReminder(tx: Queryable, input: { tenantId: string; rfqId: string; deadlineAt: Date; config: S4Config; now: Date }): Promise<void> {
  const at = reminderAt(input.deadlineAt, input.config.reminderBeforeHours, input.now);
  if (!at) {
    await addS4Event(tx, {
      tenantId: input.tenantId,
      rfqId: input.rfqId,
      eventType: 'reminder_skipped',
      actorType: 'system',
      reason: 'no_time_before_deadline',
      payload: { deadline_at: input.deadlineAt.toISOString(), reminder_before_hours: input.config.reminderBeforeHours },
    });
    return;
  }
  const scheduled = await scheduleReminderRun(tx, { tenantId: input.tenantId, rfqId: input.rfqId, deadlineAt: input.deadlineAt, resumeAt: at });
  if (scheduled.created) {
    await addS4Event(tx, {
      tenantId: input.tenantId,
      rfqId: input.rfqId,
      eventType: 'reminder_scheduled',
      actorType: 'system',
      payload: { remind_at: at.toISOString(), deadline_at: input.deadlineAt.toISOString(), run_id: scheduled.runId },
    });
  }
}

/**
 * The send button (design §2, §3): S1 read again, the request opened with
 * its deadline, one email run and one reminder run, in one transaction. A
 * second press finds the request open and shows it; it is not an error.
 */
export async function sendRfq(
  db: Db,
  input: { tenantId: string; rfqId: string; deadlineHours: number; actor: string; config: S4Config; now?: Date },
): Promise<{ ok: true; alreadyOpen: boolean; runId: string | null } | Refusal> {
  const now = input.now ?? new Date();
  const bounds = deadlineProblem(input.deadlineHours, { min: input.config.deadlineMinHours, max: input.config.deadlineMaxHours });
  if (bounds) return refuse(400, 'invalid_deadline', `the deadline must be a whole number of hours between ${input.config.deadlineMinHours} and ${input.config.deadlineMaxHours}`);
  return db.tx(async (tx) => {
    const rfq = await loadRfq(tx, input.tenantId, input.rfqId, { lock: true });
    if (!rfq) return refuse(404, 'not_found', 'request for quotes not found');
    if (rfq.status === 'open' || rfq.status === 'completed') {
      const run = await tx.query<{ id: string }>(
        `SELECT r.id FROM events e JOIN workflow_runs r ON r.event_id = e.id WHERE e.tenant_id = $1 AND e.source = 'manual' AND e.external_id = $2`,
        [input.tenantId, `${rfq.id}#send`],
      );
      return { ok: true as const, alreadyOpen: true, runId: run[0]?.id ?? null };
    }
    if (rfq.status !== 'draft') return refuse(409, 'rfq_cancelled', `${rfq.reference_code} is cancelled`);
    const workOrder = await readWorkOrder(tx, input.tenantId, rfq.work_order_id);
    if (!workOrder) return refuse(409, 'work_order_changed', 'the work order is no longer in S1');
    const eligible = quoteEligibility(workOrder);
    if (!eligible.ok) return refuse(409, 'work_order_changed', `S1 changed since the draft: ${ELIGIBILITY_MESSAGE[eligible.reason]}`);

    const deadlineAt = new Date(now.getTime() + input.deadlineHours * 3_600_000);
    await tx.query(
      `UPDATE s4_rfqs SET status = 'open', deadline_at = $3, opened_at = $4, opened_by = $5, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, rfq.id, deadlineAt, now, input.actor],
    );
    await addS4Event(tx, {
      tenantId: input.tenantId,
      rfqId: rfq.id,
      eventType: 'rfq_opened',
      actorType: 'human',
      actorId: input.actor,
      payload: { deadline_at: deadlineAt.toISOString(), deadline_hours: input.deadlineHours },
    });
    const run = await requestEmail(tx, input.tenantId, `${rfq.id}#send`, { template: 'rfq_invite', rfq_id: rfq.id, requested_by: input.actor });
    await scheduleReminder(tx, { tenantId: input.tenantId, rfqId: rfq.id, deadlineAt, config: input.config, now });
    return { ok: true as const, alreadyOpen: false, runId: run.runId };
  });
}

/**
 * A new deadline, counted from now, within the same bounds (design §4.2).
 * Vendors get no email about it; a new reminder event is made, and the old
 * one finds its deadline changed when it wakes (condition 1).
 */
export async function extendDeadline(
  db: Db,
  input: { tenantId: string; rfqId: string; hours: number; actor: string; config: S4Config; now?: Date },
): Promise<{ ok: true; deadlineAt: Date } | Refusal> {
  const now = input.now ?? new Date();
  if (deadlineProblem(input.hours, { min: input.config.deadlineMinHours, max: input.config.deadlineMaxHours })) {
    return refuse(400, 'invalid_deadline', `the deadline must be a whole number of hours between ${input.config.deadlineMinHours} and ${input.config.deadlineMaxHours}`);
  }
  return db.tx(async (tx) => {
    const rfq = await loadRfq(tx, input.tenantId, input.rfqId, { lock: true });
    if (!rfq) return refuse(404, 'not_found', 'request for quotes not found');
    if (rfq.status !== 'open') return refuse(409, 'rfq_not_open', `${rfq.reference_code} is ${rfq.status}`);
    const deadlineAt = new Date(now.getTime() + input.hours * 3_600_000);
    await tx.query(`UPDATE s4_rfqs SET deadline_at = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`, [input.tenantId, rfq.id, deadlineAt]);
    await addS4Event(tx, {
      tenantId: input.tenantId,
      rfqId: rfq.id,
      eventType: 'deadline_changed',
      actorType: 'human',
      actorId: input.actor,
      payload: { from: rfq.deadline_at?.toISOString() ?? null, to: deadlineAt.toISOString(), hours: input.hours },
    });
    await scheduleReminder(tx, { tenantId: input.tenantId, rfqId: rfq.id, deadlineAt, config: input.config, now });
    return { ok: true as const, deadlineAt };
  });
}

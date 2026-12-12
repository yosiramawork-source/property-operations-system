/**
 * Actions on inquiries and leads (design §10, §11), used by the pages and the
 * JSON API alike (ADR-0008). Each returns success or the status, code and
 * message to report. Rules the database or the pipeline also enforce are
 * checked here first, so a person gets a sentence instead of a constraint name.
 */
import type { AuthContext } from '../../../platform/http/auth.ts';
import type { ServerDeps } from '../../../platform/http/server.ts';
import { decideTask } from '../../../platform/hitl/service.ts';
import { decisionShapeProblem, S3DecisionSchema } from '../domain/decision.ts';
import { canMoveLead, LEAD_STATUSES, LOST_REASONS, type LeadStatus } from '../domain/lead-status.ts';
import { addLeadEvent } from '../state/events.ts';
import { loadInquiry, ownAddresses } from '../state/inquiries.ts';
import { replyAddressAllowed } from '../steps/resolve-decision.ts';

export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; code: string; message: string };

function refuse<T extends object>(status: number, code: string, message: string): ActionResult<T> {
  return { ok: false, status, code, message };
}

/** Phase 1: admin and coordinator decide and change leads; property_manager reads (PRD §4, Q1). */
export const canAct = (auth: AuthContext): boolean => auth.role !== 'property_manager';

/** The open S3 task of an inquiry, or null. */
export async function openTaskOfInquiry(deps: ServerDeps, inquiryId: string): Promise<{ id: string; reason: string; summary: string; expires_at: Date } | null> {
  const rows = await deps.db.query<{ id: string; reason: string; summary: string; expires_at: Date }>(
    `SELECT h.id, h.reason, h.summary, h.expires_at FROM hitl_tasks h
       JOIN s3_inquiries i ON i.run_id = h.run_id AND i.tenant_id = h.tenant_id
      WHERE h.tenant_id = $1 AND i.id = $2 AND h.decision IS NULL AND h.decided_at IS NULL`,
    [deps.config.tenantId, inquiryId],
  );
  return rows[0] ?? null;
}

export async function decideInquiry(deps: ServerDeps, auth: AuthContext, inquiryId: string, input: unknown): Promise<ActionResult<{ resumed: boolean }>> {
  const tenantId = deps.config.tenantId;
  if (!canAct(auth)) return refuse(403, 'forbidden', 'property_manager cannot decide leasing emails');
  const parsed = S3DecisionSchema.safeParse(input);
  if (!parsed.success) return refuse(400, 'invalid_body', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  const shape = decisionShapeProblem(parsed.data);
  if (shape) return refuse(400, 'invalid_body', shape);

  const found = await deps.db.query<{ id: string }>('SELECT id FROM s3_inquiries WHERE tenant_id = $1 AND id = $2', [tenantId, inquiryId]);
  if (!found[0]) return refuse(404, 'not_found', 'leasing email not found');
  const task = await openTaskOfInquiry(deps, inquiryId);
  if (!task) return refuse(409, 'no_open_task', 'this email is not waiting for a decision');

  const payload = parsed.data.payload;
  if (payload.listing_id) {
    const listed = await deps.db.query('SELECT 1 FROM s3_listings WHERE tenant_id = $1 AND id = $2 AND status = $3', [tenantId, payload.listing_id, 'listed']);
    if (listed.length === 0) return refuse(400, 'invalid_body', 'choose one of the listed units');
  }
  if (payload.reply_address) {
    const inquiry = await loadInquiry(deps.db, tenantId, inquiryId);
    const problem = replyAddressAllowed(inquiry, payload.reply_address, await ownAddresses(deps.db, deps.config.mail.selfAddresses));
    if (problem) return refuse(400, 'invalid_body', problem);
  }
  try {
    const result = await decideTask(deps.db, { tenantId, taskId: task.id, decision: parsed.data.decision, payload, decidedBy: auth.actorId });
    return { ok: true, resumed: result.resumed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/expired/.test(message)) return refuse(409, 'expired', message);
    if (/already decided/.test(message)) return refuse(409, 'already_decided', message);
    throw error;
  }
}

/**
 * Staff move a lead forward (design §1.2, §11): only forward, skipping allowed;
 * `lost` from any open status with a neutral reason code and a note; a
 * duplicate names the other lead. `first_contact_at` is set the first time a
 * lead leaves `new`.
 */
export async function changeLeadStatus(
  deps: ServerDeps,
  auth: AuthContext,
  leadId: string,
  input: { status?: string | undefined; lostReason?: string | undefined; note?: string | undefined; duplicateOf?: string | undefined },
): Promise<ActionResult<{ status: LeadStatus }>> {
  const tenantId = deps.config.tenantId;
  if (!canAct(auth)) return refuse(403, 'forbidden', 'property_manager cannot change leads');
  const to = input.status as LeadStatus | undefined;
  if (!to || !(LEAD_STATUSES as readonly string[]).includes(to)) return refuse(400, 'invalid_body', 'choose a status');
  const leads = await deps.db.query<{ id: string; status: LeadStatus }>('SELECT id, status FROM s3_leads WHERE tenant_id = $1 AND id = $2', [tenantId, leadId]);
  const lead = leads[0];
  if (!lead) return refuse(404, 'not_found', 'lead not found');
  if (!canMoveLead(lead.status, to)) return refuse(409, 'invalid_transition', `a lead cannot go from ${lead.status} to ${to}: statuses only move forward, and a closed lead stays closed`);

  let duplicateOf: string | null = null;
  if (to === 'lost') {
    if (!input.lostReason || !(LOST_REASONS as readonly string[]).includes(input.lostReason)) return refuse(400, 'invalid_body', 'a lost lead needs a reason');
    if (!input.note || input.note.trim().length < 3) return refuse(400, 'invalid_body', 'write a short note: why was it lost?');
    if (input.lostReason === 'duplicate') {
      const other = input.duplicateOf
        ? await deps.db.query<{ id: string }>('SELECT id FROM s3_leads WHERE tenant_id = $1 AND (id = $2 OR reference_code = $2) AND id <> $3', [tenantId, input.duplicateOf.trim(), leadId])
        : [];
      if (!other[0]) return refuse(400, 'invalid_body', 'a duplicate must name the other lead (its LD- code)');
      duplicateOf = other[0].id;
    }
  }

  const moved = await deps.db.tx(async (tx) => {
    const rows = await tx.query(
      `UPDATE s3_leads
          SET status = $4,
              first_contact_at = CASE WHEN first_contact_at IS NULL AND $4 <> 'new' THEN now() ELSE first_contact_at END,
              closed_at = CASE WHEN $4 IN ('won','lost') THEN now() ELSE closed_at END,
              lost_reason = $5, lost_note = $6, duplicate_of = $7, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 AND status = $3
        RETURNING id`,
      [tenantId, leadId, lead.status, to, to === 'lost' ? input.lostReason : null, to === 'lost' ? input.note!.trim() : null, duplicateOf],
    );
    if (rows.length === 0) return false;
    await addLeadEvent(tx, {
      tenantId,
      leadId,
      eventType: 'status_changed',
      actorType: 'human',
      actorId: auth.actorId,
      reason: `${lead.status}->${to}`,
      payload: { from: lead.status, to, ...(to === 'lost' ? { lost_reason: input.lostReason, note: input.note!.trim() } : {}), ...(duplicateOf ? { duplicate_of: duplicateOf } : {}) },
    });
    return true;
  });
  return moved ? { ok: true, status: to } : refuse(409, 'changed', 'the lead changed while you were looking at it; open it again');
}

export async function addLeadNote(deps: ServerDeps, auth: AuthContext, leadId: string, note: string | undefined): Promise<ActionResult> {
  const tenantId = deps.config.tenantId;
  if (!canAct(auth)) return refuse(403, 'forbidden', 'property_manager cannot add notes');
  const text = (note ?? '').trim();
  if (text.length < 2 || text.length > 2000) return refuse(400, 'invalid_body', 'a note is 2 to 2,000 characters');
  const lead = await deps.db.query('SELECT 1 FROM s3_leads WHERE tenant_id = $1 AND id = $2', [tenantId, leadId]);
  if (lead.length === 0) return refuse(404, 'not_found', 'lead not found');
  await addLeadEvent(deps.db, { tenantId, leadId, eventType: 'note_added', actorType: 'human', actorId: auth.actorId, payload: { note: text } });
  return { ok: true };
}

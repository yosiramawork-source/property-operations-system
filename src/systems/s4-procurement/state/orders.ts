/**
 * Choosing, approving and ordering (design §10). Every action is one
 * transaction, used by the pages and by the JSON API alike (ADR-0008). Money
 * decisions are checked here **and** in the database (two-person constraint,
 * one active PO per work order); the page only shows the same rules first.
 */
import { decideTask } from '../../../platform/hitl/service.ts';
import type { Db, Queryable } from '../../../platform/state/db.ts';
import { isUniqueViolation } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { S4Config } from '../domain/config.ts';
import { poCode } from '../domain/codes.ts';
import { poAllowedByS1, type PoStateReason } from '../domain/eligibility.ts';
import type { TaxStatus } from '../domain/checks.ts';
import type { PropertySnapshot } from '../domain/templates.ts';
import {
  approvalRefusal,
  labelOf,
  quoteListVersion,
  selectionReasonRequired,
  selectionRefusal,
  clearlyCheapest,
  type ComparableQuote,
} from '../domain/selection.ts';
import { readVendor, readWorkOrder } from './contracts.ts';
import { addS4Event } from './events.ts';
import { nextReference, requestEmail } from './requests.ts';
import { loadRfq, refuse, type Refusal } from './rfqs.ts';

/** Who pressed the button: the platform's AuthContext, as far as S4 needs it. */
export type Actor = { tokenId: string; actorId: string; role: string };

const DECIDING_ROLES = ['admin', 'coordinator'];

export type PoRow = {
  id: string;
  tenant_id: string;
  reference_code: string;
  rfq_id: string;
  rfq_vendor_id: string;
  quote_id: string;
  work_order_id: string;
  request_reference: string;
  vendor_id: string;
  vendor_name: string;
  vendor_email: string;
  vendor_names_normalized: string[];
  scope_text: string;
  property_snapshot: PropertySnapshot | null;
  amount_minor: string;
  currency: string;
  tax_basis: 'included' | 'not_applicable';
  start_date: string | null;
  approval_limit_minor: string;
  selection_reason: string | null;
  selection_facts: Record<string, unknown>;
  selected_by: string;
  selected_by_token: string;
  selected_at: Date;
  approved_by: string | null;
  approved_by_token: string | null;
  approved_by_role: string | null;
  approved_at: Date | null;
  status: string;
  sent_at: Date | null;
  answered_at: Date | null;
  answered_by: string | null;
  answer_note: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  mismatch_handled_at: Date | null;
};

export async function loadPo(db: Queryable, tenantId: string, poId: string, options: { lock?: boolean } = {}): Promise<PoRow | null> {
  const rows = await db.query<PoRow>(
    `SELECT *, to_char(start_date, 'YYYY-MM-DD') AS start_date FROM s4_purchase_orders WHERE tenant_id = $1 AND id = $2${options.lock ? ' FOR UPDATE' : ''}`,
    [tenantId, poId],
  );
  return rows[0] ?? null;
}

export type ActiveQuoteRow = {
  quote_id: string;
  rfq_vendor_id: string;
  code: string;
  vendor_id: string;
  vendor_name: string;
  vendor_email: string;
  total_minor: string;
  currency: string;
  tax_status: TaxStatus;
  is_conditional: boolean;
  valid_until: string | null;
  available_from: string | null;
  status: string;
};

/** The quotes of a request as the comparison table lists them (design §10.1): active ones, and every status for the version. */
export async function quotesOf(db: Queryable, tenantId: string, rfqId: string): Promise<ActiveQuoteRow[]> {
  return db.query<ActiveQuoteRow>(
    `SELECT q.id AS quote_id, q.rfq_vendor_id, v.code, v.vendor_id, v.vendor_name, v.vendor_email, q.total_minor, q.currency, q.tax_status,
            q.is_conditional, to_char(q.valid_until, 'YYYY-MM-DD') AS valid_until, to_char(q.available_from, 'YYYY-MM-DD') AS available_from, q.status
       FROM s4_quotes q JOIN s4_rfq_vendors v ON v.id = q.rfq_vendor_id AND v.tenant_id = q.tenant_id
      WHERE q.tenant_id = $1 AND v.rfq_id = $2
      ORDER BY v.suffix, q.created_at`,
    [tenantId, rfqId],
  );
}

export function comparable(row: ActiveQuoteRow): ComparableQuote {
  return { quoteId: row.quote_id, invitationId: row.rfq_vendor_id, totalMinor: Number(row.total_minor), taxStatus: row.tax_status, isConditional: row.is_conditional, validUntil: row.valid_until };
}

/** The version of the quote list the page shows (design §10.2). */
export async function currentListVersion(db: Queryable, tenantId: string, rfqId: string): Promise<string> {
  return quoteListVersion((await quotesOf(db, tenantId, rfqId)).map((q) => ({ quoteId: q.quote_id, status: q.status })));
}

/** Today's date in the tenant's zone, `YYYY-MM-DD`, for "the quote has expired". */
export function tenantToday(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type SelectInput = {
  tenantId: string;
  rfqId: string;
  quoteId: string;
  amountMinor: number;
  taxBasis: 'included' | 'not_applicable';
  startDate?: string | null;
  reason?: string | null;
  listVersion: string;
  actor: Actor;
  config: S4Config;
  timeZone: string;
  now?: Date;
};

/**
 * Choosing one quote (design §10.2): a PO `pending_approval` with copies of
 * the vendor, the work, the property and the amount. Refused when the list of
 * quotes changed since the person looked, or a reason is required and missing.
 */
export async function selectQuote(db: Db, input: SelectInput): Promise<{ ok: true; poId: string; code: string } | Refusal> {
  const now = input.now ?? new Date();
  const who = selectionRefusal(input.actor);
  if (who === 'bootstrap_token') return refuse(403, 'bootstrap_token', 'choosing a vendor needs a named person, not the bootstrap token');
  if (who) return refuse(403, 'forbidden', 'only a coordinator or an admin can choose a vendor');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) return refuse(400, 'invalid_amount', 'the final amount must be a positive whole number of minor units');
  if (input.taxBasis !== 'included' && input.taxBasis !== 'not_applicable') return refuse(400, 'invalid_tax_basis', 'the tax basis is included or not_applicable');
  if (input.startDate && !ISO_DATE.test(input.startDate)) return refuse(400, 'invalid_start_date', 'the start date is written YYYY-MM-DD');
  const reason = input.reason?.trim() || null;
  if (reason && reason.length > 2000) return refuse(400, 'invalid_reason', 'the reason is at most 2,000 characters');

  try {
    return await db.tx(async (tx) => {
      const rfq = await loadRfq(tx, input.tenantId, input.rfqId, { lock: true });
      if (!rfq) return refuse(404, 'not_found', 'request for quotes not found');
      if (rfq.status !== 'open') return refuse(409, 'rfq_not_open', `${rfq.reference_code} is ${rfq.status}`);
      const all = await quotesOf(tx, input.tenantId, rfq.id);
      const version = quoteListVersion(all.map((q) => ({ quoteId: q.quote_id, status: q.status })));
      if (version !== input.listVersion) return refuse(409, 'quotes_changed', 'the quotes changed since this page was loaded; look again before choosing');
      const active = all.filter((q) => q.status === 'active');
      const chosen = active.find((q) => q.quote_id === input.quoteId);
      if (!chosen) return refuse(409, 'quote_not_active', 'this quote is no longer active');
      const existing = await tx.query<{ reference_code: string }>(
        `SELECT reference_code FROM s4_purchase_orders WHERE tenant_id = $1 AND work_order_id = $2 AND status IN ('pending_approval','approved','sent','accepted')`,
        [input.tenantId, rfq.work_order_id],
      );
      if (existing[0]) return refuse(409, 'po_exists', `${existing[0].reference_code} is already active for this work order; cancel it first`);
      const told = await tx.query(
        `SELECT 1 FROM s4_notifications WHERE tenant_id = $1 AND rfq_vendor_id = $2 AND template_key = 'rfq_closed' AND status IN ('sent','delivered')`,
        [input.tenantId, chosen.rfq_vendor_id],
      );
      const required = selectionReasonRequired({
        chosen: comparable(chosen),
        activeQuotes: active.map(comparable),
        amountMinor: input.amountMinor,
        today: tenantToday(now, input.timeZone),
        vendorToldClosed: told.length > 0,
      });
      if (required.length > 0 && !reason) return refuse(422, 'reason_required', `a written reason is required: ${required.join(', ')}`);
      const vendor = await readVendor(tx, input.tenantId, chosen.vendor_id);
      if (!vendor) return refuse(409, 'vendor_changed', `${chosen.vendor_name} is no longer in the S2 vendor list`);

      const year = now.getUTCFullYear(); // the same year rule as request numbers
      const code = poCode(year, await nextReference(tx, input.tenantId, 'po', year));
      const poId = newId('s4po');
      const cheapest = clearlyCheapest(active.map(comparable));
      const facts = {
        list_version: version,
        clearly_cheapest: cheapest.quoteId,
        not_comparable: cheapest.quoteId === null ? cheapest.reasons : [],
        reasons_required: required,
        quotes: active.map((q) => ({ quote_id: q.quote_id, code: q.code, total_minor: Number(q.total_minor), tax_status: q.tax_status, conditional: q.is_conditional, valid_until: q.valid_until })),
      };
      await tx.query(
        `INSERT INTO s4_purchase_orders (id, tenant_id, reference_code, rfq_id, rfq_vendor_id, quote_id, work_order_id, request_reference, vendor_id, vendor_name,
                                         vendor_email, vendor_names_normalized, scope_text, property_snapshot, amount_minor, currency, tax_basis, start_date,
                                         approval_limit_minor, selection_reason, selection_facts, selected_by, selected_by_token, selected_at, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,'pending_approval')`,
        [
          poId,
          input.tenantId,
          code,
          rfq.id,
          chosen.rfq_vendor_id,
          chosen.quote_id,
          rfq.work_order_id,
          rfq.request_reference,
          chosen.vendor_id,
          chosen.vendor_name,
          chosen.vendor_email,
          [...new Set([vendor.normalized_name, ...vendor.normalized_aliases])],
          rfq.scope_text,
          rfq.property_snapshot === null ? null : JSON.stringify(rfq.property_snapshot),
          input.amountMinor,
          chosen.currency,
          input.taxBasis,
          input.startDate ?? chosen.available_from,
          input.config.approvalLimitMinor,
          reason,
          JSON.stringify(facts),
          input.actor.actorId,
          input.actor.tokenId,
          now,
        ],
      );
      await addS4Event(tx, {
        tenantId: input.tenantId,
        rfqId: rfq.id,
        rfqVendorId: chosen.rfq_vendor_id,
        purchaseOrderId: poId,
        eventType: 'vendor_selected',
        actorType: 'human',
        actorId: input.actor.actorId,
        reason: reason ? 'with_reason' : null,
        payload: { quote_id: chosen.quote_id, amount_minor: input.amountMinor, tax_basis: input.taxBasis, reasons_required: required },
      });
      return { ok: true as const, poId, code };
    });
  } catch (error) {
    if (isUniqueViolation(error, 's4_pos_one_active')) return refuse(409, 'po_exists', 'another purchase order became active for this work order at the same moment');
    throw error;
  }
}

const S1_MESSAGE: Record<PoStateReason, string> = {
  work_order_missing: 'the work order is no longer in S1',
  work_order_closed: 'the work order is completed or cancelled in S1',
  assigned_elsewhere: 'S1 assigns the work to someone else',
  request_not_waiting: 'the request is no longer waiting for a vendor in S1',
};

/** Why S1 no longer allows this PO (design §10.4), or null. */
export async function s1Problem(db: Queryable, po: Pick<PoRow, 'tenant_id' | 'work_order_id' | 'vendor_names_normalized'>): Promise<{ reason: PoStateReason; message: string } | null> {
  const state = poAllowedByS1(await readWorkOrder(db, po.tenant_id, po.work_order_id), po.vendor_names_normalized);
  return state.ok ? null : { reason: state.reason, message: S1_MESSAGE[state.reason] };
}

/**
 * Approving (design §10.3): the matrix of roles and people, then every reason
 * to refuse, then the PO is `approved` and its email run made, in one
 * transaction. A second press finds it approved and shows it.
 */
export async function approvePo(db: Db, input: { tenantId: string; poId: string; actor: Actor; now?: Date }): Promise<{ ok: true; alreadyApproved: boolean; runId: string | null } | Refusal> {
  const now = input.now ?? new Date();
  return db.tx(async (tx) => {
    const po = await loadPo(tx, input.tenantId, input.poId, { lock: true });
    if (!po) return refuse(404, 'not_found', 'purchase order not found');
    if (po.status === 'approved' || po.status === 'sent' || po.status === 'accepted') {
      const run = await tx.query<{ id: string }>(`SELECT r.id FROM events e JOIN workflow_runs r ON r.event_id = e.id WHERE e.tenant_id = $1 AND e.source = 'manual' AND e.external_id = $2`, [
        input.tenantId,
        `${po.id}#issue`,
      ]);
      return { ok: true as const, alreadyApproved: true, runId: run[0]?.id ?? null };
    }
    if (po.status !== 'pending_approval') return refuse(409, 'po_not_pending', `${po.reference_code} is ${po.status}`);
    const refusal = approvalRefusal({
      amountMinor: Number(po.amount_minor),
      limitMinor: Number(po.approval_limit_minor),
      approver: { tokenId: input.actor.tokenId, actorId: input.actor.actorId, role: input.actor.role as 'admin', label: labelOf(input.actor.actorId) },
      selector: { tokenId: po.selected_by_token, label: labelOf(po.selected_by) },
    });
    if (refusal === 'bootstrap_token') return refuse(403, refusal, 'approving needs a named person, not the bootstrap token');
    if (refusal === 'role_cannot_approve') return refuse(403, 'forbidden', 'only a coordinator or an admin can approve');
    if (refusal === 'above_limit_needs_admin') return refuse(403, refusal, 'above the approval limit only an admin can approve');
    if (refusal) return refuse(403, refusal, 'above the approval limit a second person must approve: not the token or the name that chose the vendor');

    const open = await tx.query<{ id: string }>(
      `SELECT id FROM s4_messages WHERE tenant_id = $1 AND status IN ('received','needs_review') AND (rfq_vendor_id = $2 OR from_address = $3) LIMIT 1`,
      [input.tenantId, po.rfq_vendor_id, po.vendor_email],
    );
    if (open[0]) return refuse(409, 'vendor_message_open', `a message from ${po.vendor_name} is not handled yet; it may correct or withdraw the price`);
    const quote = await tx.query<{ status: string }>('SELECT status FROM s4_quotes WHERE tenant_id = $1 AND id = $2', [input.tenantId, po.quote_id]);
    if (quote[0]?.status !== 'active') return refuse(409, 'quote_not_active', `the quote this PO was made from is ${quote[0]?.status ?? 'missing'}; cancel the PO and choose again`);
    const s1 = await s1Problem(tx, po);
    if (s1) return refuse(409, 's1_not_allowed', s1.message);
    const vendor = await readVendor(tx, input.tenantId, po.vendor_id);
    if (!vendor || !vendor.is_active || !vendor.emails.map((e) => e.toLowerCase()).includes(po.vendor_email)) {
      return refuse(409, 'vendor_changed', `${po.vendor_name} is no longer active in S2, or ${po.vendor_email} is no longer one of its addresses`);
    }

    await tx.query(
      `UPDATE s4_purchase_orders SET status = 'approved', approved_by = $3, approved_by_token = $4, approved_by_role = $5, approved_at = $6, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, po.id, input.actor.actorId, input.actor.tokenId, input.actor.role, now],
    );
    await addS4Event(tx, {
      tenantId: input.tenantId,
      rfqId: po.rfq_id,
      rfqVendorId: po.rfq_vendor_id,
      purchaseOrderId: po.id,
      eventType: 'po_approved',
      actorType: 'human',
      actorId: input.actor.actorId,
      payload: { amount_minor: Number(po.amount_minor), role: input.actor.role },
    });
    const run = await requestEmail(tx, input.tenantId, `${po.id}#issue`, { template: 'po_issue', purchase_order_id: po.id, requested_by: input.actor.actorId });
    return { ok: true as const, alreadyApproved: false, runId: run.runId };
  });
}

/**
 * The vendor's answer, from an email or a phone call (design §10.5).
 * Accepted: the request is completed. Refused: the invitation is declined,
 * its quote withdrawn, and the request stays open.
 */
export async function answerPo(
  db: Db,
  input: { tenantId: string; poId: string; answer: 'accepted' | 'refused'; note: string; actor: Actor; now?: Date },
): Promise<{ ok: true; already: boolean } | Refusal> {
  if (!DECIDING_ROLES.includes(input.actor.role)) return refuse(403, 'forbidden', 'only a coordinator or an admin can record the vendor\'s answer');
  const note = input.note.trim();
  if (note.length === 0 || note.length > 2000) return refuse(400, 'invalid_note', 'write how the vendor answered (email or phone), at most 2,000 characters');
  const now = input.now ?? new Date();
  return db.tx(async (tx) => {
    const po = await loadPo(tx, input.tenantId, input.poId, { lock: true });
    if (!po) return refuse(404, 'not_found', 'purchase order not found');
    if (po.status === input.answer) return { ok: true as const, already: true };
    if (po.status !== 'sent') return refuse(409, 'po_not_sent', `${po.reference_code} is ${po.status}; only a sent PO can be answered`);
    const rfq = await loadRfq(tx, input.tenantId, po.rfq_id, { lock: true });
    await tx.query(
      `UPDATE s4_purchase_orders SET status = $3, answered_at = $4, answered_by = $5, answer_note = $6, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, po.id, input.answer, now, input.actor.actorId, note],
    );
    const base = { tenantId: input.tenantId, rfqId: po.rfq_id, rfqVendorId: po.rfq_vendor_id, purchaseOrderId: po.id, actorType: 'human' as const, actorId: input.actor.actorId };
    await addS4Event(tx, { ...base, eventType: 'po_answered', reason: input.answer, payload: { note } });
    if (input.answer === 'accepted') {
      if (rfq?.status === 'open') {
        await tx.query(`UPDATE s4_rfqs SET status = 'completed', completed_at = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`, [input.tenantId, po.rfq_id, now]);
        await addS4Event(tx, { ...base, eventType: 'rfq_completed', payload: { purchase_order_id: po.id } });
      }
    } else {
      await tx.query(`UPDATE s4_rfq_vendors SET status = 'declined', updated_at = now() WHERE tenant_id = $1 AND id = $2 AND status IN ('sent','quoted')`, [input.tenantId, po.rfq_vendor_id]);
      const withdrawn = await tx.query<{ id: string }>(
        `UPDATE s4_quotes SET status = 'withdrawn', updated_at = now() WHERE tenant_id = $1 AND rfq_vendor_id = $2 AND status = 'active' RETURNING id`,
        [input.tenantId, po.rfq_vendor_id],
      );
      for (const quote of withdrawn) await addS4Event(tx, { ...base, eventType: 'quote_withdrawn', reason: 'po_refused', payload: { quote_id: quote.id } });
    }
    return { ok: true as const, already: false };
  });
}

/** Whether an attempt to send the PO may have reached the vendor (design §10.6): a reserved or failed row. */
async function issueAttempted(db: Queryable, tenantId: string, poId: string): Promise<'none' | 'maybe' | 'sent' | 'undeliverable'> {
  const rows = await db.query<{ status: string }>(`SELECT status FROM s4_notifications WHERE tenant_id = $1 AND purchase_order_id = $2 AND template_key = 'po_issue'`, [tenantId, poId]);
  const status = rows[0]?.status;
  if (!status) return 'none';
  if (status === 'undeliverable') return 'undeliverable';
  if (status === 'sent' || status === 'delivered') return 'sent';
  return 'maybe';
}

/**
 * Cancelling a PO (design §10.6). A reason is always required. A PO the
 * vendor may have received gets a `po_cancel` email through the worker; one
 * that never left gets none. While the send run is executing the cancel is
 * refused: the person tries again a moment later.
 */
export async function cancelPo(
  db: Db,
  input: { tenantId: string; poId: string; reason: string; actor: Actor; now?: Date },
): Promise<{ ok: true; already: boolean; cancelEmail: boolean } | Refusal> {
  if (!DECIDING_ROLES.includes(input.actor.role)) return refuse(403, 'forbidden', 'only a coordinator or an admin can cancel a purchase order');
  const reason = input.reason.trim();
  if (reason.length === 0 || reason.length > 2000) return refuse(400, 'invalid_reason', 'a reason is required, at most 2,000 characters');
  const now = input.now ?? new Date();
  const result = await db.tx(async (tx) => {
    const po = await loadPo(tx, input.tenantId, input.poId, { lock: true });
    if (!po) return refuse(404, 'not_found', 'purchase order not found');
    if (po.status === 'cancelled') return { ok: true as const, already: true, cancelEmail: false, heldTask: null as string | null };
    if (po.status === 'refused') return refuse(409, 'po_final', `${po.reference_code} was refused by the vendor; it is final`);

    let heldTask: string | null = null;
    if (po.status === 'approved') {
      const run = await tx.query<{ id: string; status: string }>(
        `SELECT r.id, r.status FROM events e JOIN workflow_runs r ON r.event_id = e.id
          WHERE e.tenant_id = $1 AND e.source = 'manual' AND e.external_id = $2 FOR UPDATE OF r`,
        [input.tenantId, `${po.id}#issue`],
      );
      if (run[0]?.status === 'EXECUTING') return refuse(409, 'sending_now', 'the PO is being sent right now; try again in a moment');
      if (run[0]?.status === 'NEEDS_HUMAN') {
        const task = await tx.query<{ id: string }>(`SELECT id FROM hitl_tasks WHERE tenant_id = $1 AND run_id = $2 AND step_name = 'recheck' AND decision IS NULL ORDER BY created_at DESC LIMIT 1`, [
          input.tenantId,
          run[0].id,
        ]);
        heldTask = task[0]?.id ?? null;
      }
    }
    const attempt = await issueAttempted(tx, input.tenantId, po.id);
    const cancelEmail = (po.status === 'sent' || po.status === 'accepted' || attempt === 'maybe' || attempt === 'sent') && attempt !== 'undeliverable';
    await tx.query(
      `UPDATE s4_purchase_orders SET status = 'cancelled', cancelled_at = $3, cancelled_by = $4, cancel_reason = $5, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, po.id, now, input.actor.actorId, reason],
    );
    const base = { tenantId: input.tenantId, rfqId: po.rfq_id, rfqVendorId: po.rfq_vendor_id, purchaseOrderId: po.id, actorType: 'human' as const, actorId: input.actor.actorId };
    await addS4Event(tx, { ...base, eventType: 'po_cancelled', reason, payload: { from: po.status, cancel_email: cancelEmail } });
    if (po.status === 'accepted') {
      const reopened = await tx.query(`UPDATE s4_rfqs SET status = 'open', completed_at = NULL, updated_at = now() WHERE tenant_id = $1 AND id = $2 AND status = 'completed' RETURNING id`, [
        input.tenantId,
        po.rfq_id,
      ]);
      if (reopened.length > 0) await addS4Event(tx, { ...base, eventType: 'rfq_reopened', reason: 'po_cancelled', payload: { purchase_order_id: po.id } });
    }
    if (cancelEmail) await requestEmail(tx, input.tenantId, `${po.id}#cancel`, { template: 'po_cancel', purchase_order_id: po.id, requested_by: input.actor.actorId });
    return { ok: true as const, already: false, cancelEmail, heldTask };
  });
  if (!result.ok) return result;
  // A held PO: the cancel answers its task, so no task is left behind (design §10.6).
  if (result.heldTask) {
    try {
      await decideTask(db, { tenantId: input.tenantId, taskId: result.heldTask, decision: 'reject', payload: { note: reason }, decidedBy: input.actor.actorId });
    } catch {
      // Decided at the same moment by someone else: the run finds the PO cancelled either way.
    }
  }
  return { ok: true, already: result.already, cancelEmail: result.cancelEmail };
}

/** Cancelling a request (design §10.6): refused while it has an active PO. */
export async function cancelRfq(db: Db, input: { tenantId: string; rfqId: string; reason: string; actor: Actor; now?: Date }): Promise<{ ok: true; already: boolean } | Refusal> {
  if (!DECIDING_ROLES.includes(input.actor.role)) return refuse(403, 'forbidden', 'only a coordinator or an admin can cancel a request for quotes');
  const reason = input.reason.trim();
  if (reason.length === 0 || reason.length > 2000) return refuse(400, 'invalid_reason', 'a reason is required, at most 2,000 characters');
  const now = input.now ?? new Date();
  return db.tx(async (tx) => {
    const rfq = await loadRfq(tx, input.tenantId, input.rfqId, { lock: true });
    if (!rfq) return refuse(404, 'not_found', 'request for quotes not found');
    if (rfq.status === 'cancelled') return { ok: true as const, already: true };
    const active = await tx.query<{ reference_code: string }>(
      `SELECT reference_code FROM s4_purchase_orders WHERE tenant_id = $1 AND rfq_id = $2 AND status IN ('pending_approval','approved','sent','accepted')`,
      [input.tenantId, rfq.id],
    );
    if (active[0]) return refuse(409, 'po_active', `${active[0].reference_code} is active; cancel the PO first`);
    await tx.query(
      `UPDATE s4_rfqs SET status = 'cancelled', cancelled_at = $3, cancelled_by = $4, cancel_reason = $5, completed_at = NULL, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, rfq.id, now, input.actor.actorId, reason],
    );
    await addS4Event(tx, { tenantId: input.tenantId, rfqId: rfq.id, eventType: 'rfq_cancelled', actorType: 'human', actorId: input.actor.actorId, reason, payload: { from: rfq.status } });
    return { ok: true as const, already: false };
  });
}

/**
 * "Tell the vendors it is closed" (design §7): after the request is completed
 * or cancelled. One run per closing; who is told is decided when it is sent.
 */
export async function notifyClosed(db: Db, input: { tenantId: string; rfqId: string; actor: Actor }): Promise<{ ok: true; created: boolean; runId: string | null } | Refusal> {
  if (!DECIDING_ROLES.includes(input.actor.role)) return refuse(403, 'forbidden', 'only a coordinator or an admin can send the closing notice');
  return db.tx(async (tx) => {
    const rfq = await loadRfq(tx, input.tenantId, input.rfqId, { lock: true });
    if (!rfq) return refuse(404, 'not_found', 'request for quotes not found');
    const closedAt = rfq.status === 'completed' ? rfq.completed_at : rfq.status === 'cancelled' ? rfq.cancelled_at : null;
    if (!closedAt) return refuse(409, 'rfq_not_closed', `${rfq.reference_code} is ${rfq.status}; the closing notice is sent after it is completed or cancelled`);
    const run = await requestEmail(tx, input.tenantId, `${rfq.id}#closed#${closedAt.toISOString()}`, { template: 'rfq_closed', rfq_id: rfq.id, requested_by: input.actor.actorId });
    return { ok: true as const, created: run.created, runId: run.runId };
  });
}

/** "Already handled" for a vendor mismatch with S1 (design §10.7): S1 cannot change the vendor yet (PRD Q3). */
export async function markMismatchHandled(db: Db, input: { tenantId: string; poId: string; note: string; actor: Actor; now?: Date }): Promise<{ ok: true } | Refusal> {
  if (!DECIDING_ROLES.includes(input.actor.role)) return refuse(403, 'forbidden', 'only a coordinator or an admin can mark this as handled');
  const note = input.note.trim();
  if (note.length === 0 || note.length > 2000) return refuse(400, 'invalid_note', 'write what was done, at most 2,000 characters');
  return db.tx(async (tx) => {
    const po = await loadPo(tx, input.tenantId, input.poId, { lock: true });
    if (!po) return refuse(404, 'not_found', 'purchase order not found');
    await tx.query(
      `UPDATE s4_purchase_orders SET mismatch_handled_at = $3, mismatch_handled_by = $4, mismatch_note = $5, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, po.id, input.now ?? new Date(), input.actor.actorId, note],
    );
    await addS4Event(tx, { tenantId: input.tenantId, rfqId: po.rfq_id, purchaseOrderId: po.id, eventType: 'mismatch_handled', actorType: 'human', actorId: input.actor.actorId, reason: note });
    return { ok: true as const };
  });
}

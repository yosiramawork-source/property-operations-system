/**
 * Pipeline `procurement.email.requested` (design §3, §8): load → recheck →
 * send → readback. The button made the run; the worker sends. `recheck`
 * reads the newest state, because a run can wait a long time: no invitation
 * for a cancelled request, no PO that is no longer approved. Rows already
 * sent are never sent again, but their bookkeeping is always completed.
 */
import { findTaskForRun, openTask } from '../../../platform/hitl/service.ts';
import type { HitlReason, Step, StepContext, StepOutcome } from '../../../platform/orchestration/types.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { loadS4Config, type S4Config } from '../domain/config.ts';
import type { TemplateData } from '../domain/templates.ts';
import { invitationThread, notificationOf, sendS4Email, type PlannedEmail } from '../state/mailer.ts';
import type { EmailRequest } from '../state/requests.ts';
import { addS4Event } from '../state/events.ts';
import { loadPo, s1Problem, type PoRow } from '../state/orders.ts';
import { requestEmail } from '../state/requests.ts';
import { invitationsOf, loadRfq, type InvitationRow, type RfqRow } from '../state/rfqs.ts';

const TEMPLATES = ['rfq_invite', 'rfq_closed', 'po_issue', 'po_cancel'] as const;

export async function eventPayload<T>(ctx: StepContext): Promise<T> {
  if (!ctx.eventId) throw new PermanentError('run has no event');
  const rows = await ctx.db.query<{ payload: T }>('SELECT payload FROM events WHERE tenant_id = $1 AND id = $2', [ctx.tenant.tenantId, ctx.eventId]);
  if (!rows[0]) throw new PermanentError(`event ${ctx.eventId} not found`);
  return rows[0].payload;
}

export const loadStep: Step = {
  name: 'load',
  async run(ctx) {
    const request = await eventPayload<EmailRequest>(ctx);
    if (!TEMPLATES.includes(request.template) || !request.requested_by) {
      throw new PermanentError(`unknown email request ${JSON.stringify(request).slice(0, 200)}`);
    }
    return { kind: 'continue', output: request };
  },
};

export type Plan = { sendable: boolean; skipReason: string | null; emails: PlannedEmail[] };

/** The invitation as the vendor receives it. Also the preview staff check before sending (design §2, AC-8). */
export function inviteData(rfq: Pick<RfqRow, 'scope_text' | 'property_snapshot'>, invitation: Pick<InvitationRow, 'code'>, deadlineAt: Date, timeZone: string, config: S4Config): TemplateData {
  return {
    key: 'rfq_invite',
    code: invitation.code,
    scope: rfq.scope_text,
    property: rfq.property_snapshot,
    deadlineAt,
    timeZone,
    replyAddress: config.inboundAddresses[0]!,
    office: config.officeContact,
  };
}

/** The PO as the vendor receives it. Also the preview the approver reads (design §10.3). */
export function poIssueData(po: PoRow, code: string, config: S4Config): TemplateData {
  return {
    key: 'po_issue',
    poCode: po.reference_code,
    code,
    requestReference: po.request_reference,
    scope: po.scope_text,
    property: po.property_snapshot,
    amountMinor: Number(po.amount_minor),
    currency: po.currency,
    taxBasis: po.tax_basis,
    startDate: po.start_date,
    replyAddress: config.inboundAddresses[0]!,
    office: config.officeContact,
  };
}

/** The emails one request stands for, as the state is now. */
export async function planEmails(ctx: StepContext, config: S4Config, request: EmailRequest): Promise<Plan> {
  const tenantId = ctx.tenant.tenantId;
  const office = config.officeContact;
  const replyAddress = config.inboundAddresses[0]!;
  switch (request.template) {
    case 'rfq_invite': {
      const rfq = await loadRfq(ctx.db, tenantId, request.rfq_id);
      if (!rfq) throw new PermanentError(`request for quotes ${request.rfq_id} not found`);
      const invitations = await invitationsOf(ctx.db, tenantId, rfq.id);
      const emails = invitations.map((invitation): PlannedEmail => {
        const data = inviteData(rfq, invitation, rfq.deadline_at ?? new Date(0), ctx.tenant.timezone, config);
        return { rfqId: rfq.id, rfqVendorId: invitation.id, purchaseOrderId: null, templateKey: 'rfq_invite', to: invitation.vendor_email, requestedBy: request.requested_by, data, thread: null };
      });
      return { sendable: rfq.status === 'open' && rfq.deadline_at !== null, skipReason: rfq.status === 'open' ? null : `rfq_${rfq.status}`, emails };
    }
    case 'po_issue':
    case 'po_cancel': {
      const po = await loadPo(ctx.db, tenantId, request.purchase_order_id);
      if (!po) throw new PermanentError(`purchase order ${request.purchase_order_id} not found`);
      const code = await invitationCode(ctx, po.rfq_vendor_id);
      const data: TemplateData = request.template === 'po_issue' ? poIssueData(po, code, config) : { key: 'po_cancel', poCode: po.reference_code, code, replyAddress, office };
      // A PO that is (or was) on its way: a `sent` one only completes its bookkeeping.
      const sendable = request.template === 'po_issue' ? ['approved', 'sent', 'accepted'].includes(po.status) : po.status === 'cancelled';
      return {
        sendable,
        skipReason: sendable ? null : `po_${po.status}`,
        emails: [{ rfqId: po.rfq_id, rfqVendorId: po.rfq_vendor_id, purchaseOrderId: po.id, templateKey: request.template, to: po.vendor_email, requestedBy: request.requested_by, data, thread: null }],
      };
    }
    case 'rfq_closed': {
      const rfq = await loadRfq(ctx.db, tenantId, request.rfq_id);
      if (!rfq) throw new PermanentError(`request for quotes ${request.rfq_id} not found`);
      const accepted = await ctx.db.query<{ rfq_vendor_id: string }>(`SELECT rfq_vendor_id FROM s4_purchase_orders WHERE tenant_id = $1 AND rfq_id = $2 AND status = 'accepted'`, [tenantId, rfq.id]);
      // Only invitations that were sent, that did not decline themselves, and without an accepted PO (design §7).
      const told = (await invitationsOf(ctx.db, tenantId, rfq.id)).filter(
        (i) => i.sent_at !== null && i.status !== 'declined' && i.status !== 'undeliverable' && !accepted.some((a) => a.rfq_vendor_id === i.id),
      );
      const sendable = rfq.status === 'completed' || rfq.status === 'cancelled';
      return {
        sendable,
        skipReason: sendable ? null : `rfq_${rfq.status}`,
        emails: told.map((invitation): PlannedEmail => ({
          rfqId: rfq.id,
          rfqVendorId: invitation.id,
          purchaseOrderId: null,
          templateKey: 'rfq_closed',
          to: invitation.vendor_email,
          requestedBy: request.requested_by,
          data: { key: 'rfq_closed', code: invitation.code, replyAddress, office },
          thread: null,
        })),
      };
    }
  }
}

async function invitationCode(ctx: StepContext, rfqVendorId: string): Promise<string> {
  const rows = await ctx.db.query<{ code: string }>('SELECT code FROM s4_rfq_vendors WHERE tenant_id = $1 AND id = $2', [ctx.tenant.tenantId, rfqVendorId]);
  if (!rows[0]) throw new PermanentError(`invitation ${rfqVendorId} not found`);
  return rows[0].code;
}

const RECHECK = 'recheck';

/**
 * Design §10.4: S1 is read again just before a PO goes out. When it no longer
 * allows the PO, the PO is held: not sent, the run waits for a person. Approve
 * checks again (and holds again if S1 still says no); reject cancels the PO.
 * There is no "send anyway".
 */
async function holdOrRelease(ctx: StepContext, po: PoRow, config: S4Config): Promise<StepOutcome | null> {
  const tenantId = ctx.tenant.tenantId;
  const task = await findTaskForRun(ctx.db, tenantId, ctx.runId, RECHECK);
  if (task && task.decision === null) {
    return { kind: 'wait_human', reason: task.reason as HitlReason, summary: task.summary, proposed: task.proposed, output: { held: true } };
  }
  if (task?.decision === 'reject') {
    const decidedBy = task.decided_by ?? 'unknown';
    const note = (task.decision_payload as { note?: string } | null)?.note?.trim() || 'held: S1 no longer allows this PO';
    await ctx.db.tx(async (tx) => {
      const locked = await loadPo(tx, tenantId, po.id, { lock: true });
      if (locked?.status !== 'approved') return;
      await tx.query(
        `UPDATE s4_purchase_orders SET status = 'cancelled', cancelled_at = now(), cancelled_by = $3, cancel_reason = $4, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
        [tenantId, po.id, decidedBy, note],
      );
      await addS4Event(tx, { tenantId, rfqId: po.rfq_id, rfqVendorId: po.rfq_vendor_id, purchaseOrderId: po.id, eventType: 'po_cancelled', actorType: 'human', actorId: decidedBy, reason: note, payload: { from: 'approved', held: true } });
      // An earlier attempt may have reached the vendor before S1 changed (design §10.6).
      const attempt = await tx.query<{ status: string }>(`SELECT status FROM s4_notifications WHERE tenant_id = $1 AND purchase_order_id = $2 AND template_key = 'po_issue'`, [tenantId, po.id]);
      if (attempt[0] && attempt[0].status !== 'undeliverable') {
        await requestEmail(tx, tenantId, `${po.id}#cancel`, { template: 'po_cancel', purchase_order_id: po.id, requested_by: decidedBy });
      }
    });
    return { kind: 'reject', reason: 'hitl_rejected', output: { final: 'po_cancelled' } };
  }
  const problem = await s1Problem(ctx.db, po);
  if (!problem) return null;
  const summary = `${po.reference_code} to ${po.vendor_name} is held: ${problem.message}. Approve to check S1 again, or reject to cancel the PO.`;
  const proposed = { purchase_order_id: po.id, reason: problem.reason };
  await openTask(ctx.db, { tenantId, runId: ctx.runId, stepName: RECHECK, reason: 'rule_conflict', summary, proposed, expiresInHours: config.reviewExpiryHours });
  await addS4Event(ctx.db, { tenantId, rfqId: po.rfq_id, rfqVendorId: po.rfq_vendor_id, purchaseOrderId: po.id, eventType: 'po_held', actorType: 'system', reason: problem.reason });
  return { kind: 'wait_human', reason: 'rule_conflict', summary, proposed, output: { held: true } };
}

export const recheckStep: Step = {
  name: 'recheck',
  async run(ctx) {
    const request = ctx.outputs.load as EmailRequest;
    const config = await loadS4Config(ctx.db, ctx.tenant.tenantId);
    const plan = await planEmails(ctx, config, request);
    if (request.template === 'po_issue' && !plan.sendable) {
      // Held, then cancelled from the PO page: cancelPo already cancelled the PO and answered the
      // held task "reject". The run ends the same way as a reject from the review queue.
      const task = await findTaskForRun(ctx.db, ctx.tenant.tenantId, ctx.runId, RECHECK);
      if (task?.decision === 'reject') return { kind: 'reject', reason: 'hitl_rejected', output: { final: 'po_cancelled' } };
    }
    if (request.template === 'po_issue' && plan.sendable) {
      const po = (await loadPo(ctx.db, ctx.tenant.tenantId, request.purchase_order_id))!;
      const row = await notificationOf(ctx.db, ctx.tenant.tenantId, plan.emails[0]!);
      const gone = row && ['sent', 'delivered', 'undeliverable'].includes(row.status);
      if (po.status === 'approved' && !gone) {
        const held = await holdOrRelease(ctx, po, config);
        if (held) return held;
      }
    }
    return { kind: 'continue', output: { sendable: plan.sendable, skipReason: plan.skipReason, count: plan.emails.length } };
  },
};

export type SendSummary = { sent: number; alreadySent: number; undeliverable: number; skipped: number; skipReason: string | null };

export const sendStep: Step = {
  name: 'send',
  async run(ctx) {
    const request = ctx.outputs.load as EmailRequest;
    const config = await loadS4Config(ctx.db, ctx.tenant.tenantId);
    // Planned again, not taken from `recheck`: a retry may come much later.
    const plan = await planEmails(ctx, config, request);
    const summary: SendSummary = { sent: 0, alreadySent: 0, undeliverable: 0, skipped: 0, skipReason: plan.skipReason };
    for (const email of plan.emails) {
      const existing = await notificationOf(ctx.db, ctx.tenant.tenantId, email);
      const done = existing && ['sent', 'delivered', 'undeliverable'].includes(existing.status);
      if (!plan.sendable && !done) {
        summary.skipped += 1;
        continue;
      }
      const planned = email.templateKey === 'rfq_invite' ? email : { ...email, thread: await invitationThread(ctx.db, ctx.tenant.tenantId, email.rfqVendorId) };
      const outcome = await sendS4Email(ctx, { tenantId: ctx.tenant.tenantId, locale: ctx.tenant.locale, s4: config, email: planned });
      if (outcome.status === 'sent') summary.sent += 1;
      else if (outcome.status === 'already_sent') summary.alreadySent += 1;
      else summary.undeliverable += 1;
    }
    return { kind: 'continue', output: summary };
  },
};

/** What the run left behind, read back from the database (design §3, `readback`). */
export const readbackStep: Step = {
  name: 'readback',
  async run(ctx) {
    const request = ctx.outputs.load as EmailRequest;
    const config = await loadS4Config(ctx.db, ctx.tenant.tenantId);
    const plan = await planEmails(ctx, config, request);
    const rows = await Promise.all(plan.emails.map((email) => notificationOf(ctx.db, ctx.tenant.tenantId, email)));
    const statuses = rows.map((row) => row?.status ?? 'none');
    if (plan.sendable && statuses.some((status) => !['sent', 'delivered', 'undeliverable'].includes(status))) {
      throw new PermanentError(`readback: an email of ${request.template} was neither sent nor refused (${statuses.join(', ')})`);
    }
    if (request.template === 'po_issue' && statuses[0] === 'sent') {
      const po = await loadPo(ctx.db, ctx.tenant.tenantId, request.purchase_order_id);
      if (po?.status === 'approved') throw new PermanentError(`readback: ${po.reference_code} was sent but is still approved`);
    }
    return { kind: 'done', output: { template: request.template, statuses } };
  },
};

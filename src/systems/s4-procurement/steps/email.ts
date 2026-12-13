/**
 * Pipeline `procurement.email.requested` (design §3, §8): load → recheck →
 * send → readback. The button made the run; the worker sends. `recheck`
 * reads the newest state, because a run can wait a long time: no invitation
 * for a cancelled request, no PO that is no longer approved. Rows already
 * sent are never sent again, but their bookkeeping is always completed.
 */
import type { Step, StepContext } from '../../../platform/orchestration/types.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { loadS4Config, type S4Config } from '../domain/config.ts';
import type { TemplateData } from '../domain/templates.ts';
import { invitationThread, notificationOf, sendS4Email, type PlannedEmail } from '../state/mailer.ts';
import type { EmailRequest } from '../state/requests.ts';
import { invitationsOf, loadRfq } from '../state/rfqs.ts';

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

/** The emails one request stands for, as the state is now. Extended per template by later tasks. */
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
        const data: TemplateData = {
          key: 'rfq_invite',
          code: invitation.code,
          scope: rfq.scope_text,
          property: rfq.property_snapshot,
          deadlineAt: rfq.deadline_at ?? new Date(0),
          timeZone: ctx.tenant.timezone,
          replyAddress,
          office,
        };
        return { rfqId: rfq.id, rfqVendorId: invitation.id, purchaseOrderId: null, templateKey: 'rfq_invite', to: invitation.vendor_email, requestedBy: request.requested_by, data, thread: null };
      });
      return { sendable: rfq.status === 'open' && rfq.deadline_at !== null, skipReason: rfq.status === 'open' ? null : `rfq_${rfq.status}`, emails };
    }
    default:
      throw new PermanentError(`template ${request.template} is not handled yet`);
  }
}

export const recheckStep: Step = {
  name: 'recheck',
  async run(ctx) {
    const request = ctx.outputs.load as EmailRequest;
    const config = await loadS4Config(ctx.db, ctx.tenant.tenantId);
    const plan = await planEmails(ctx, config, request);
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
    return { kind: 'done', output: { template: request.template, statuses } };
  },
};

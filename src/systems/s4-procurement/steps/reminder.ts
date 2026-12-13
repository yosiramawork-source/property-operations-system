/**
 * Pipeline `procurement.reminder.due` (design §4.1). The run sleeps until
 * `deadline_at − reminder_before_hours`; when it wakes it checks the six
 * conditions again and sends `rfq_reminder` only to invited vendors that have
 * not answered. A laptop that was off past the reminder time sends it late if
 * the deadline has not passed, and skips it otherwise.
 */
import type { Step, StepContext } from '../../../platform/orchestration/types.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { loadS4Config } from '../domain/config.ts';
import { quoteEligibility, reminderSkip, type ReminderSkip } from '../domain/eligibility.ts';
import { readWorkOrder } from '../state/contracts.ts';
import { addS4Event } from '../state/events.ts';
import { invitationThread, notificationOf, sendS4Email, type PlannedEmail } from '../state/mailer.ts';
import type { ReminderRequest } from '../state/requests.ts';
import { hasActivePo, invitationsOf, loadRfq } from '../state/rfqs.ts';
import { eventPayload } from './email.ts';

const RFQ_LEVEL: readonly ReminderSkip[] = ['deadline_changed', 'rfq_not_waiting', 'deadline_passed', 'work_order_changed'];

async function skipOnce(ctx: StepContext, input: { rfqId: string; rfqVendorId: string | null; reason: ReminderSkip; deadlineAt: string }): Promise<void> {
  const existing = await ctx.db.query(
    `SELECT 1 FROM s4_events WHERE tenant_id = $1 AND rfq_id = $2 AND event_type = 'reminder_skipped' AND reason = $3
        AND rfq_vendor_id IS NOT DISTINCT FROM $4 AND payload->>'deadline_at' = $5 LIMIT 1`,
    [ctx.tenant.tenantId, input.rfqId, input.reason, input.rfqVendorId, input.deadlineAt],
  );
  if (existing.length > 0) return;
  await addS4Event(ctx.db, {
    tenantId: ctx.tenant.tenantId,
    rfqId: input.rfqId,
    rfqVendorId: input.rfqVendorId,
    eventType: 'reminder_skipped',
    actorType: 'system',
    reason: input.reason,
    payload: { deadline_at: input.deadlineAt, run_id: ctx.runId },
  });
}

export const remindStep: Step = {
  name: 'remind',
  async run(ctx) {
    const tenantId = ctx.tenant.tenantId;
    const request = await eventPayload<ReminderRequest>(ctx);
    const rfq = await loadRfq(ctx.db, tenantId, request.rfq_id);
    if (!rfq) throw new PermanentError(`request for quotes ${request.rfq_id} not found`);
    const config = await loadS4Config(ctx.db, tenantId);
    const workOrder = await readWorkOrder(ctx.db, tenantId, rfq.work_order_id);
    const activePo = await hasActivePo(ctx.db, tenantId, rfq.id);
    const now = new Date();
    const invitations = await invitationsOf(ctx.db, tenantId, rfq.id);
    const result = { sent: [] as string[], skipped: [] as { code: string | null; reason: ReminderSkip }[] };

    for (const invitation of invitations) {
      const planned: PlannedEmail = {
        rfqId: rfq.id,
        rfqVendorId: invitation.id,
        purchaseOrderId: null,
        templateKey: 'rfq_reminder',
        to: invitation.vendor_email,
        requestedBy: null,
        data: {
          key: 'rfq_reminder',
          code: invitation.code,
          deadlineAt: rfq.deadline_at ?? new Date(request.deadline_at),
          timeZone: ctx.tenant.timezone,
          replyAddress: config.inboundAddresses[0]!,
          office: config.officeContact,
        },
        thread: await invitationThread(ctx.db, tenantId, invitation.id),
      };
      const row = await notificationOf(ctx.db, tenantId, planned);
      // A reminder this run sent before the worker died: finish its bookkeeping, it is not a skip.
      const sentByAnEarlierAttempt =
        row?.status === 'sent' &&
        (await ctx.db.query(`SELECT 1 FROM s4_events WHERE tenant_id = $1 AND event_type = 'email_sent' AND payload->>'notification_id' = $2`, [tenantId, row.id])).length === 0;
      const messages = await ctx.db.query('SELECT 1 FROM s4_messages WHERE tenant_id = $1 AND rfq_vendor_id = $2 LIMIT 1', [tenantId, invitation.id]);
      const skip = sentByAnEarlierAttempt
        ? null
        : reminderSkip({
            eventDeadlineAt: new Date(request.deadline_at),
            rfqStatus: rfq.status,
            rfqDeadlineAt: rfq.deadline_at,
            hasActivePo: activePo,
            workOrderStillEligible: workOrder !== null && quoteEligibility(workOrder).ok,
            invitationStatus: invitation.status,
            hasMessage: messages.length > 0,
            alreadyReminded: row !== null && ['sent', 'delivered', 'undeliverable'].includes(row.status),
            now,
          });
      if (skip && RFQ_LEVEL.includes(skip)) {
        await skipOnce(ctx, { rfqId: rfq.id, rfqVendorId: null, reason: skip, deadlineAt: request.deadline_at });
        result.skipped.push({ code: null, reason: skip });
        return { kind: 'done', output: result };
      }
      if (skip) {
        await skipOnce(ctx, { rfqId: rfq.id, rfqVendorId: invitation.id, reason: skip, deadlineAt: request.deadline_at });
        result.skipped.push({ code: invitation.code, reason: skip });
        continue;
      }
      const outcome = await sendS4Email(ctx, { tenantId, locale: ctx.tenant.locale, s4: config, email: planned });
      if (outcome.status !== 'undeliverable') result.sent.push(invitation.code);
    }
    return { kind: 'done', output: result };
  },
};

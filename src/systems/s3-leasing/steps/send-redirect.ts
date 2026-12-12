import type { Step } from '../../../platform/orchestration/types.ts';
import { loadS3Config } from '../domain/config.ts';
import { addLeadEvent } from '../state/events.ts';
import { inquiryForRun, ownAddresses } from '../state/inquiries.ts';
import { sendRedirect } from '../state/replies.ts';
import type { CheckOutput } from './check.ts';

export type RedirectOutput = { needed: boolean; status: string | null };

/**
 * Redirect Sender (design §8 step 3, D5): a repair report sent to the leasing
 * address gets the redirect template BEFORE it waits in the queue, like S1's
 * emergency alert: a person with a leaking pipe must not wait for the leasing
 * staff. At most one redirect per address per window. S3 never forwards the
 * email to S1 and writes nothing to S1's tables.
 */
export const sendRedirectStep: Step = {
  name: 'send_redirect',
  async run(ctx) {
    const check = ctx.outputs.check as CheckOutput;
    if (check.decision.kind !== 'redirect_then_review') {
      return { kind: 'continue', output: { needed: false, status: null } satisfies RedirectOutput };
    }
    const inquiry = await inquiryForRun(ctx.db, ctx.tenant.tenantId, ctx.runId);
    const config = await loadS3Config(ctx.db, ctx.tenant.tenantId);
    if (!check.replyTarget) {
      await addLeadEvent(ctx.db, { tenantId: ctx.tenant.tenantId, inquiryId: inquiry.id, eventType: 'notification_skipped', actorType: 'system', reason: 'no_reply_target', payload: { template: 'maintenance_redirect' } });
      return { kind: 'continue', output: { needed: true, status: 'no_reply_target' } satisfies RedirectOutput };
    }
    const result = await sendRedirect(ctx, {
      tenantId: ctx.tenant.tenantId,
      inquiryId: inquiry.id,
      to: check.replyTarget,
      data: { key: 'maintenance_redirect', maintenanceAddress: config.maintenanceRedirectAddress, emergencyPhone: config.emergencyPhone },
      locale: ctx.tenant.locale,
      inReplyTo: inquiry.message_id,
      replyTo: config.inboundAddresses[0]!,
      windowHours: config.redirectMinIntervalHours,
      ownAddresses: await ownAddresses(ctx.db, ctx.config.mail.selfAddresses),
    });
    if (result.status === 'sent' || result.status === 'already_sent') {
      await ctx.db.query(`UPDATE s3_inquiries SET redirect_sent_at = COALESCE(redirect_sent_at, now()) WHERE tenant_id = $1 AND id = $2`, [
        ctx.tenant.tenantId,
        inquiry.id,
      ]);
    }
    await addLeadEvent(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      inquiryId: inquiry.id,
      eventType: result.status === 'sent' || result.status === 'already_sent' ? 'redirect_sent' : 'notification_skipped',
      actorType: 'system',
      reason: result.status === 'skipped_interval' ? 'redirect_interval' : result.status,
      payload: { template: 'maintenance_redirect', ...('notificationId' in result ? { notification_id: result.notificationId } : { blocked_by: result.blockingNotificationId }) },
    });
    return { kind: 'continue', output: { needed: true, status: result.status } satisfies RedirectOutput };
  },
};

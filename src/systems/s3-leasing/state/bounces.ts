import type { BounceHook } from '../../../platform/notifications/bounces.ts';
import { addLeadEvent } from './events.ts';

/**
 * A reply of S3 bounced (ADR-0019): the lead's timeline says so, in the same
 * words as a reply the server refused at once. The lead's status and
 * `first_response_at` stay; the alert `s3_reply_undelivered` asks staff to call.
 */
export const recordS3Bounce: BounceHook = async (tx, bounced) => {
  await addLeadEvent(tx, {
    tenantId: bounced.tenantId,
    inquiryId: bounced.ownerId,
    leadId: bounced.extra.lead_id ?? null,
    eventType: 'notification_skipped',
    actorType: 'system',
    reason: 'bounced',
    payload: { template: bounced.templateKey, notification_id: bounced.id, status: bounced.status },
  });
};

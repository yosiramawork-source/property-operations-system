import type { Db } from '../../../platform/state/db.ts';
import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { normalizeMessageId } from '../../../platform/adapters/email/normalize.ts';
import { findNotificationsByMessageIds } from '../../../platform/notifications/send-once.ts';
import { S1_NOTIFICATIONS } from '../services/notification-service.ts';

export type ThreadResolution = {
  requestId: string;
  via: 'notification' | 'previous_inbound' | 'references';
};

/**
 * Finds the request an inbound message belongs to.
 *
 * Order: the message we sent (In-Reply-To pointing at our notification), then
 * any earlier inbound message of the same thread, then the References chain.
 * A `Re:` subject is never evidence on its own (docs/plans §4 Review Focus #2).
 */
export async function resolveThread(
  db: Db,
  tenantId: string,
  email: InboundEmail,
): Promise<ThreadResolution | null> {
  const candidates: { messageId: string; via: ThreadResolution['via'] }[] = [];
  if (email.inReplyTo) candidates.push({ messageId: normalizeMessageId(email.inReplyTo), via: 'notification' });
  for (const reference of email.references) {
    candidates.push({ messageId: normalizeMessageId(reference), via: 'references' });
  }

  for (const candidate of candidates) {
    if (!candidate.messageId) continue;
    // The Message-ID lookup is the platform's (ADR-0017 item 6); the order of the clues is S1's.
    const notification = await findNotificationsByMessageIds(db, S1_NOTIFICATIONS, tenantId, [candidate.messageId]);
    if (notification[0]) return { requestId: notification[0].ownerId, via: 'notification' };

    // An earlier follow-up carries the request id in its payload. The email
    // that *opened* a request does not (the request did not exist yet), so that
    // one is found through the request it created. Without the join, a reporter
    // replying to their own first email opened a second request.
    const event = await db.query<{ request_id: string | null }>(
      `SELECT COALESCE(e.payload->>'request_id', r.id) AS request_id
         FROM events e
         LEFT JOIN s1_requests r ON r.tenant_id = e.tenant_id AND r.event_id = e.id
        WHERE e.tenant_id = $1 AND e.source = 'email' AND e.external_id = $2
        LIMIT 1`,
      [tenantId, candidate.messageId],
    );
    const requestId = event[0]?.request_id;
    if (requestId) return { requestId, via: 'previous_inbound' };
  }

  return null;
}

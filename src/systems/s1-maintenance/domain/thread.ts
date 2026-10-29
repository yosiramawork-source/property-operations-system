import type { Db } from '../../../platform/state/db.ts';
import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { normalizeMessageId } from '../../../platform/adapters/email/normalize.ts';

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
    const notification = await db.query<{ request_id: string }>(
      `SELECT request_id FROM s1_notifications
        WHERE tenant_id = $1 AND provider_message_id = $2
        LIMIT 1`,
      [tenantId, candidate.messageId],
    );
    if (notification[0]) return { requestId: notification[0].request_id, via: 'notification' };

    const event = await db.query<{ request_id: string | null }>(
      `SELECT payload->>'request_id' AS request_id
         FROM events
        WHERE tenant_id = $1 AND source = 'email' AND external_id = $2
        LIMIT 1`,
      [tenantId, candidate.messageId],
    );
    const requestId = event[0]?.request_id;
    if (requestId) return { requestId, via: 'previous_inbound' };
  }

  return null;
}

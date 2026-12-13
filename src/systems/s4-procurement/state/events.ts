import type { Queryable } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';

export type S4EventType =
  | 'rfq_created'
  | 'rfq_opened'
  | 'deadline_changed'
  | 'email_sent'
  | 'email_undeliverable'
  | 'reminder_scheduled'
  | 'reminder_skipped'
  | 'message_received'
  | 'message_checked'
  | 'review_opened'
  | 'message_decided'
  | 'quote_recorded'
  | 'quote_replaced'
  | 'quote_withdrawn'
  | 'vendor_selected'
  | 'po_approved'
  | 'po_held'
  | 'po_answered'
  | 'po_cancelled'
  | 'rfq_completed'
  | 'rfq_reopened'
  | 'rfq_cancelled'
  | 'mismatch_handled';

/** One line of S4's timeline (schema §12): about a request, an invitation, a message or a PO. */
export async function addS4Event(
  db: Queryable,
  input: {
    tenantId: string;
    rfqId?: string | null;
    rfqVendorId?: string | null;
    messageId?: string | null;
    purchaseOrderId?: string | null;
    eventType: S4EventType;
    actorType: 'system' | 'human';
    actorId?: string | null;
    reason?: string | null;
    payload?: unknown;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO s4_events (id, tenant_id, rfq_id, rfq_vendor_id, message_id, purchase_order_id, event_type, actor_type, actor_id, reason, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      newId('s4evt'),
      input.tenantId,
      input.rfqId ?? null,
      input.rfqVendorId ?? null,
      input.messageId ?? null,
      input.purchaseOrderId ?? null,
      input.eventType,
      input.actorType,
      input.actorId ?? null,
      input.reason ?? null,
      input.payload === undefined ? null : JSON.stringify(input.payload),
    ],
  );
}

/**
 * Whether the timeline already has this line for this notification: the
 * bookkeeping of a resumed run writes it once (design §8, S3 finding 2).
 */
export async function hasNotificationEvent(db: Queryable, tenantId: string, eventType: 'email_sent' | 'email_undeliverable', notificationId: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM s4_events WHERE tenant_id = $1 AND event_type = $2 AND payload->>'notification_id' = $3 LIMIT 1`,
    [tenantId, eventType, notificationId],
  );
  return rows.length > 0;
}

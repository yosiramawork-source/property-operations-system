import type { Queryable } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';

export type LeadEventType =
  | 'received'
  | 'extracted'
  | 'checked'
  | 'redirect_sent'
  | 'review_opened'
  | 'decided'
  | 'lead_created'
  | 'inquiry_attached'
  | 'notified'
  | 'notification_skipped'
  | 'status_changed'
  | 'note_added';

/** One line of S3's timeline (schema §9): about an inquiry, a lead, or both. */
export async function addLeadEvent(
  db: Queryable,
  input: {
    tenantId: string;
    inquiryId?: string | null;
    leadId?: string | null;
    eventType: LeadEventType;
    actorType: 'system' | 'human';
    actorId?: string | null;
    reason?: string | null;
    payload?: unknown;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO s3_lead_events (id, tenant_id, lead_id, inquiry_id, event_type, actor_type, actor_id, reason, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      newId('s3evt'),
      input.tenantId,
      input.leadId ?? null,
      input.inquiryId ?? null,
      input.eventType,
      input.actorType,
      input.actorId ?? null,
      input.reason ?? null,
      input.payload === undefined ? null : JSON.stringify(input.payload),
    ],
  );
}

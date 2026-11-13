import type { Db, Queryable } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';
import type { EmailEventPayload, StoredAttachment } from '../steps/ingest-email.ts';
import type { IssueCategory, Urgency } from '../domain/extraction-schema.ts';
import type { RequestStatus } from '../domain/status.ts';

export type RequestRow = {
  id: string;
  tenant_id: string;
  run_id: string | null;
  event_id: string | null;
  channel: string;
  source_external_id: string | null;
  reference_code: string;
  reporter_contact_id: string | null;
  property_id: string | null;
  unit_reference: string | null;
  issue_category: IssueCategory;
  urgency: Urgency;
  urgency_source: 'none' | 'rule' | 'model' | 'human';
  description_raw: string;
  description_normalized: string | null;
  status: RequestStatus;
  confidence_score: string | null;
  duplicate_of: string | null;
  opened_at: Date;
  first_response_at: Date | null;
};

export async function loadRequest(db: Db, tenantId: string, requestId: string): Promise<RequestRow> {
  const rows = await db.query<RequestRow>(
    `SELECT id, tenant_id, run_id, event_id, channel, source_external_id, reference_code,
            reporter_contact_id, property_id, unit_reference, issue_category, urgency,
            urgency_source, description_raw, description_normalized, status, confidence_score,
            duplicate_of, opened_at, first_response_at
       FROM s1_requests WHERE tenant_id = $1 AND id = $2`,
    [tenantId, requestId],
  );
  const row = rows[0];
  if (!row) throw new Error(`request ${requestId} not found for tenant ${tenantId}`);
  return row;
}

/** Links stored attachment files to a request. Safe to repeat for the same files. */
export async function recordAttachments(
  db: Queryable,
  tenantId: string,
  requestId: string,
  attachments: StoredAttachment[],
): Promise<void> {
  for (const attachment of attachments) {
    await db.query(
      `INSERT INTO s1_attachments (id, tenant_id, request_id, kind, storage_ref, mime_type, bytes, checksum_sha256)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (tenant_id, checksum_sha256) DO NOTHING`,
      [
        newId('s1att'),
        tenantId,
        requestId,
        attachment.kind,
        attachment.storageRef,
        attachment.mimeType,
        attachment.bytes,
        attachment.checksum,
      ],
    );
  }
}

/**
 * Everything the reporter wrote that counts as source text: the subject of the
 * email that opened the request, the subject of the email being processed, and
 * the accumulated body. A property or an emergency keyword that appears only in
 * a subject line is still something the reporter said.
 */
export async function loadSourceText(
  db: Queryable,
  request: RequestRow,
  current: EmailEventPayload,
): Promise<string> {
  const subjects = new Set<string>();
  if (request.event_id) {
    const rows = await db.query<{ subject: string | null }>(
      `SELECT payload->>'subject' AS subject FROM events WHERE tenant_id = $1 AND id = $2`,
      [request.tenant_id, request.event_id],
    );
    const original = rows[0]?.subject?.trim();
    if (original) subjects.add(original);
  }
  const latest = current.subject?.trim();
  if (latest) subjects.add(latest);
  return [...subjects, request.description_raw].join('\n');
}

export async function loadEventPayload(db: Db, eventId: string | null): Promise<EmailEventPayload> {
  if (!eventId) throw new Error('run has no event payload');
  const rows = await db.query<{ payload: EmailEventPayload }>(
    'SELECT payload FROM events WHERE id = $1',
    [eventId],
  );
  const payload = rows[0]?.payload;
  if (!payload) throw new Error(`event ${eventId} has no payload`);
  return payload;
}

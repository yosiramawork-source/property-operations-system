import type { Db } from '../../../platform/state/db.ts';
import type { EmailEventPayload } from '../steps/ingest-email.ts';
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

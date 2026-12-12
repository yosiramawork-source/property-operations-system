import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import type { EmailIngestDeps } from '../../../platform/adapters/email/router.ts';
import type { InboundRoute } from '../../../platform/tenancy/tenant-context.ts';
import { newId } from '../../../shared/ids.ts';
import { loadS3Config } from '../domain/config.ts';
import { addLeadEvent } from '../state/events.ts';
import { S3_EVENT_TYPE, S3_EXTERNAL_ID_SUFFIX, S3_SYSTEM_KEY } from '../system-key.ts';

export type S3EventPayload = {
  message_id: string;
  from: { address: string; name: string | null };
  to: string[];
  reply_to: string[];
  subject: string | null;
  text: string | null;
  in_reply_to: string | null;
  references: string[];
  received_at: string;
  attachments: AttachmentMeta[];
};

export type AttachmentMeta = { filename: string | null; mime_type: string; bytes: number };

export type S3IngestResult = { kind: 'created'; eventId: string; runId: string; inquiryId: string } | { kind: 'duplicate'; eventId: string };

/** Very large bodies are kept up to this size; the check step refuses anything over 20,000 characters anyway. */
const MAX_STORED_BODY = 100_000;

/**
 * S3's part of email intake (Inquiry Intake, design §2): one event, one
 * RECEIVED run and one inquiry per email to the leasing address, all in one
 * transaction. No business logic here.
 *
 * - external_id is `<Message-ID>#leasing`, so an email sent to S1 and S3 at
 *   once is taken by both, once each (ADR-0011).
 * - Attachments are never stored or read: only their name, type and size
 *   (S3-A8). Prospects attach payslips and identity documents.
 * - The channel is decided by the sender: a registered portal sender is
 *   `portal`, anyone else `direct` (design §3.1).
 */
export async function ingestS3Email(deps: EmailIngestDeps, email: InboundEmail, route: InboundRoute): Promise<S3IngestResult> {
  const tenantId = route.tenant.tenantId;
  const externalId = `${email.messageId}${S3_EXTERNAL_ID_SUFFIX}`;
  const known = await deps.db.query<{ id: string }>(
    'SELECT id FROM events WHERE tenant_id = $1 AND source = $2 AND external_id = $3',
    [tenantId, 'email', externalId],
  );
  if (known[0]) return { kind: 'duplicate', eventId: known[0].id };

  const config = await loadS3Config(deps.db, tenantId);
  const from = email.from.address.trim().toLowerCase();
  const portal = config.portalSenders.find((sender) => sender.address === from) ?? null;
  const attachments: AttachmentMeta[] = email.attachments.map((a) => ({ filename: a.filename, mime_type: a.mimeType, bytes: a.bytes }));
  const now = new Date();
  // The sender's Date header, unless it claims the future: the base of the reply-time target (AC-8).
  const receivedAt = email.date && email.date.getTime() <= now.getTime() ? email.date : now;

  const payload: S3EventPayload = {
    message_id: email.messageId,
    from: { address: from, name: email.from.name },
    to: email.to.map((recipient) => recipient.address),
    reply_to: email.replyTo ?? [],
    subject: email.subject,
    text: email.text,
    in_reply_to: email.inReplyTo,
    references: email.references,
    received_at: receivedAt.toISOString(),
    attachments,
  };

  const eventId = newId('evt');
  const runId = newId('run');
  const inquiryId = newId('s3inq');
  const created = await deps.db.tx(async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO events (id, tenant_id, source, type, schema_version, external_id, occurred_at, payload, raw_payload)
       VALUES ($1,$2,'email',$3,1,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, source, external_id) DO NOTHING
       RETURNING id`,
      [
        eventId,
        tenantId,
        S3_EVENT_TYPE,
        externalId,
        receivedAt,
        JSON.stringify(payload),
        JSON.stringify({ subject: email.subject, from: email.from, to: payload.to, reply_to: payload.reply_to, text: email.text }),
      ],
    );
    if (!inserted[0]) return false;
    await tx.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, event_id, status) VALUES ($1,$2,$3,$4,'RECEIVED')`, [
      runId,
      tenantId,
      S3_SYSTEM_KEY,
      eventId,
    ]);
    await tx.query(
      `INSERT INTO s3_inquiries (id, tenant_id, run_id, event_id, source_external_id, message_id, in_reply_to, channel, portal_key,
                                 from_address, reply_to_addresses, subject, body_text, attachments_meta, status, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'received',$15)`,
      [
        inquiryId,
        tenantId,
        runId,
        eventId,
        externalId,
        email.messageId,
        email.inReplyTo,
        portal ? 'portal' : 'direct',
        portal?.key ?? null,
        from,
        payload.reply_to,
        email.subject,
        email.text === null ? null : email.text.slice(0, MAX_STORED_BODY),
        JSON.stringify(attachments),
        receivedAt,
      ],
    );
    await addLeadEvent(tx, {
      tenantId,
      inquiryId,
      eventType: 'received',
      actorType: 'system',
      reason: portal ? 'portal' : 'direct',
      payload: { attachments: attachments.length, ...(portal ? { portal: portal.key } : {}) },
    });
    return true;
  });
  if (!created) {
    const again = await deps.db.query<{ id: string }>('SELECT id FROM events WHERE tenant_id = $1 AND source = $2 AND external_id = $3', [tenantId, 'email', externalId]);
    return { kind: 'duplicate', eventId: again[0]!.id };
  }
  return { kind: 'created', eventId, runId, inquiryId };
}

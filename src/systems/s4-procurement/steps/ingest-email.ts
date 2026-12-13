import type { InboundAttachment, InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import type { EmailIngestDeps } from '../../../platform/adapters/email/router.ts';
import { storeAttachments, type StoredAttachment } from '../../../platform/storage/attachments.ts';
import type { InboundRoute } from '../../../platform/tenancy/tenant-context.ts';
import { newId } from '../../../shared/ids.ts';
import { addS4Event } from '../state/events.ts';
import { S4_EXTERNAL_ID_SUFFIX, S4_MESSAGE_EVENT, S4_SYSTEM_KEY } from '../system-key.ts';

export type PdfRef = { filename: string | null; mime_type: string; bytes: number; checksum: string; stored: StoredAttachment | null };
export type AttachmentMeta = { filename: string | null; mime_type: string; bytes: number };

export type S4EventPayload = {
  message_id: string;
  from: { address: string; name: string | null };
  to: string[];
  subject: string | null;
  text: string | null;
  in_reply_to: string | null;
  references: string[];
  received_at: string;
  pdfs: PdfRef[];
  other_attachments: AttachmentMeta[];
};

export type S4IngestResult = { kind: 'created'; eventId: string; runId: string; messageId: string } | { kind: 'duplicate'; eventId: string };

/** Very large bodies are kept up to this size; check 2 refuses anything over 20,000 characters anyway. */
const MAX_STORED_BODY = 100_000;

export function isPdf(attachment: Pick<InboundAttachment, 'filename' | 'mimeType'>): boolean {
  return attachment.mimeType.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(attachment.filename ?? '');
}

/**
 * S4's part of email intake (design §5.1): one event, one RECEIVED run and one
 * message per email to the procurement address, in one transaction. No
 * business logic here.
 *
 * - external_id is `<Message-ID>#procurement`, so an email sent to S2 and S4
 *   at once is taken by both, once each (ADR-0011).
 * - PDFs are stored with the platform's attachment storage, so staff can open
 *   the original when they confirm a price. Other attachments are only named.
 */
export async function ingestS4Email(deps: EmailIngestDeps, email: InboundEmail, route: InboundRoute): Promise<S4IngestResult> {
  const tenantId = route.tenant.tenantId;
  const externalId = `${email.messageId}${S4_EXTERNAL_ID_SUFFIX}`;
  const known = await deps.db.query<{ id: string }>('SELECT id FROM events WHERE tenant_id = $1 AND source = $2 AND external_id = $3', [tenantId, 'email', externalId]);
  if (known[0]) return { kind: 'duplicate', eventId: known[0].id };

  const pdfs: PdfRef[] = [];
  for (const attachment of email.attachments.filter(isPdf)) {
    // Each PDF on its own against the size cap, like S2: one large file must not stop a small one.
    const { stored } = await storeAttachments({ attachmentDir: deps.config.mail.attachmentDir, maxAttachmentBytes: deps.config.mail.maxAttachmentBytes }, tenantId, [attachment]);
    pdfs.push({ filename: attachment.filename, mime_type: attachment.mimeType, bytes: attachment.bytes, checksum: attachment.checksumSha256, stored: stored[0] ?? null });
  }
  const others: AttachmentMeta[] = email.attachments.filter((a) => !isPdf(a)).map((a) => ({ filename: a.filename, mime_type: a.mimeType, bytes: a.bytes }));
  const now = new Date();
  // The sender's Date header, unless it claims the future: "late" is judged on it.
  const receivedAt = email.date && email.date.getTime() <= now.getTime() ? email.date : now;
  const from = email.from.address.trim().toLowerCase();
  const payload: S4EventPayload = {
    message_id: email.messageId,
    from: { address: from, name: email.from.name },
    to: email.to.map((recipient) => recipient.address),
    subject: email.subject,
    text: email.text,
    in_reply_to: email.inReplyTo,
    references: email.references,
    received_at: receivedAt.toISOString(),
    pdfs,
    other_attachments: others,
  };

  const eventId = newId('evt');
  const runId = newId('run');
  const messageId = newId('s4msg');
  const created = await deps.db.tx(async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO events (id, tenant_id, source, type, schema_version, external_id, occurred_at, payload, raw_payload)
       VALUES ($1,$2,'email',$3,1,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, source, external_id) DO NOTHING
       RETURNING id`,
      [eventId, tenantId, S4_MESSAGE_EVENT, externalId, receivedAt, JSON.stringify(payload), JSON.stringify({ subject: email.subject, from: email.from, to: payload.to, text: email.text })],
    );
    if (!inserted[0]) return false;
    await tx.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, event_id, status) VALUES ($1,$2,$3,$4,'RECEIVED')`, [runId, tenantId, S4_SYSTEM_KEY, eventId]);
    await tx.query(
      `INSERT INTO s4_messages (id, tenant_id, run_id, event_id, source_external_id, message_id, in_reply_to, from_address, subject, body_text,
                                attachments_meta, status, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'received',$12)`,
      [
        messageId,
        tenantId,
        runId,
        eventId,
        externalId,
        email.messageId,
        email.inReplyTo,
        from,
        email.subject,
        email.text === null ? null : email.text.slice(0, MAX_STORED_BODY),
        JSON.stringify([...pdfs.map((p) => ({ filename: p.filename, mime_type: p.mime_type, bytes: p.bytes, stored: p.stored !== null })), ...others]),
        receivedAt,
      ],
    );
    await addS4Event(tx, { tenantId, messageId, eventType: 'message_received', actorType: 'system', payload: { pdfs: pdfs.length, other_attachments: others.length } });
    return true;
  });
  if (!created) {
    const again = await deps.db.query<{ id: string }>('SELECT id FROM events WHERE tenant_id = $1 AND source = $2 AND external_id = $3', [tenantId, 'email', externalId]);
    return { kind: 'duplicate', eventId: again[0]!.id };
  }
  return { kind: 'created', eventId, runId, messageId };
}

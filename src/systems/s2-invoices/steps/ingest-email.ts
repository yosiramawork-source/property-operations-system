import type { InboundAttachment, InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import type { EmailIngestDeps } from '../../../platform/adapters/email/router.ts';
import { storeAttachments, type StoredAttachment } from '../../../platform/storage/attachments.ts';
import type { InboundRoute } from '../../../platform/tenancy/tenant-context.ts';
import { newId } from '../../../shared/ids.ts';
import { S2_EVENT_TYPE, S2_SYSTEM_KEY } from '../system-key.ts';

/** One invoice document as it arrived (design §2): a PDF, or the email body when there is no PDF. */
export type InvoiceDocumentRef =
  | { kind: 'pdf'; filename: string | null; mimeType: string; bytes: number; checksum: string; stored: StoredAttachment | null }
  | { kind: 'email_body' };

export type S2EventPayload = {
  message_id: string;
  from: { address: string; name: string | null };
  to: string[];
  subject: string | null;
  text: string | null;
  received_at: string;
  /** How many PDFs the email had: subject and body are searched for an MR reference only when it had at most one. */
  pdf_count: number;
  document: InvoiceDocumentRef;
  /** Attachments that are not read as invoices (pictures, spreadsheets), named so a person knows they came. */
  other_attachments: { filename: string | null; mime_type: string; bytes: number }[];
};

export type S2IngestResult =
  | { kind: 'created'; eventIds: string[]; runIds: string[]; duplicates: number }
  | { kind: 'duplicate'; eventIds: string[] };

export function isPdf(attachment: Pick<InboundAttachment, 'filename' | 'mimeType'>): boolean {
  return attachment.mimeType.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(attachment.filename ?? '');
}

/**
 * S2's part of email intake, called by the platform router for a message sent
 * to an S2 address (ADR-0011). One event and one RECEIVED run per PDF, or one
 * for the body when there is no PDF. No business logic here.
 *
 * The event's external_id always carries a suffix (`#<sha256>` or `#body`):
 * S1 uses the bare Message-ID, and a message sent to both systems must not
 * look like a duplicate to whichever takes it second.
 */
export async function ingestS2Email(deps: EmailIngestDeps, email: InboundEmail, route: InboundRoute): Promise<S2IngestResult> {
  const tenantId = route.tenant.tenantId;
  const pdfs = email.attachments.filter(isPdf);
  const others = email.attachments
    .filter((attachment) => !isPdf(attachment))
    .map((attachment) => ({ filename: attachment.filename, mime_type: attachment.mimeType, bytes: attachment.bytes }));

  const documents: { externalId: string; pdf: InboundAttachment | null }[] =
    pdfs.length > 0
      ? pdfs.map((pdf) => ({ externalId: `${email.messageId}#${pdf.checksumSha256}`, pdf }))
      : [{ externalId: `${email.messageId}#body`, pdf: null }];

  const eventIds: string[] = [];
  const runIds: string[] = [];
  let duplicates = 0;
  for (const document of documents) {
    // Checked before anything is written: the mailbox hands a message out again
    // after a restart, and a known document must not be stored twice.
    const known = await deps.db.query<{ id: string }>(
      'SELECT id FROM events WHERE tenant_id = $1 AND source = $2 AND external_id = $3',
      [tenantId, 'email', document.externalId],
    );
    if (known[0]) {
      eventIds.push(known[0].id);
      duplicates += 1;
      continue;
    }

    let ref: InvoiceDocumentRef = { kind: 'email_body' };
    if (document.pdf) {
      // Each PDF is stored on its own against the size cap: one large invoice
      // must not stop a small one in the same email from being kept.
      const { stored } = await storeAttachments(
        { attachmentDir: deps.config.mail.attachmentDir, maxAttachmentBytes: deps.config.mail.maxAttachmentBytes },
        tenantId,
        [document.pdf],
      );
      ref = {
        kind: 'pdf',
        filename: document.pdf.filename,
        mimeType: document.pdf.mimeType,
        bytes: document.pdf.bytes,
        checksum: document.pdf.checksumSha256,
        stored: stored[0] ?? null,
      };
    }

    const payload: S2EventPayload = {
      message_id: email.messageId,
      from: email.from,
      to: email.to.map((recipient) => recipient.address),
      subject: email.subject,
      text: email.text,
      received_at: (email.date ?? new Date()).toISOString(),
      pdf_count: pdfs.length,
      document: ref,
      other_attachments: others,
    };

    const eventId = newId('evt');
    const runId = newId('run');
    const created = await deps.db.tx(async (tx) => {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO events (id, tenant_id, source, type, schema_version, external_id, occurred_at, payload, raw_payload)
         VALUES ($1,$2,'email',$3,1,$4,$5,$6,$7)
         ON CONFLICT (tenant_id, source, external_id) DO NOTHING
         RETURNING id`,
        [
          eventId,
          tenantId,
          S2_EVENT_TYPE,
          document.externalId,
          email.date ?? new Date(),
          JSON.stringify(payload),
          JSON.stringify({ subject: email.subject, from: email.from, to: payload.to, text: email.text }),
        ],
      );
      if (!inserted[0]) return false;
      await tx.query(
        `INSERT INTO workflow_runs (id, tenant_id, system_key, event_id, status) VALUES ($1,$2,$3,$4,'RECEIVED')`,
        [runId, tenantId, S2_SYSTEM_KEY, eventId],
      );
      return true;
    });
    if (created) {
      eventIds.push(eventId);
      runIds.push(runId);
    } else {
      duplicates += 1;
    }
  }

  return runIds.length > 0 ? { kind: 'created', eventIds, runIds, duplicates } : { kind: 'duplicate', eventIds };
}

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Step, StepContext } from '../../../platform/orchestration/types.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { TextStatus } from '../domain/checks.ts';
import { readBodyText, readPdfText } from '../../../platform/documents/pdf-text.ts';
import { addInvoiceEvent } from '../state/invoices.ts';
import type { S2EventPayload } from './ingest-email.ts';

export async function loadS2Payload(ctx: Pick<StepContext, 'db' | 'tenant' | 'eventId'>): Promise<S2EventPayload> {
  const rows = await ctx.db.query<{ payload: S2EventPayload; external_id: string }>(
    'SELECT payload, external_id FROM events WHERE tenant_id = $1 AND id = $2',
    [ctx.tenant.tenantId, ctx.eventId],
  );
  if (!rows[0]) throw new PermanentError(`event ${ctx.eventId ?? '(none)'} not found for this run`);
  return rows[0].payload;
}

export type PrepareOutput = { invoiceId: string };

/**
 * Opens the invoice: one row in `received`, its source document, and the
 * attachments that are not read, so a person can see everything that came.
 * Idempotent per run (s2_invoices.run_id is unique).
 */
export const prepareStep: Step = {
  name: 'prepare',
  async run(ctx) {
    const existing = await ctx.db.query<{ id: string }>('SELECT id FROM s2_invoices WHERE tenant_id = $1 AND run_id = $2', [
      ctx.tenant.tenantId,
      ctx.runId,
    ]);
    if (existing[0]) return { kind: 'continue', output: { invoiceId: existing[0].id } satisfies PrepareOutput };

    const payload = await loadS2Payload(ctx);
    const event = await ctx.db.query<{ external_id: string }>('SELECT external_id FROM events WHERE id = $1', [ctx.eventId]);
    const invoiceId = newId('s2inv');
    await ctx.db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO s2_invoices (id, tenant_id, run_id, event_id, source_external_id, sender_email, status)
         VALUES ($1,$2,$3,$4,$5,$6,'received')`,
        [invoiceId, ctx.tenant.tenantId, ctx.runId, ctx.eventId, event[0]!.external_id, payload.from.address.toLowerCase() || null],
      );
      const document = payload.document;
      await tx.query(
        `INSERT INTO s2_invoice_documents (id, tenant_id, invoice_id, kind, is_invoice_source, filename, mime_type, storage_ref,
                                           bytes, checksum_sha256, text_status)
         VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8,$9,'not_read')`,
        document.kind === 'pdf'
          ? [newId('s2doc'), ctx.tenant.tenantId, invoiceId, 'pdf', document.filename, document.mimeType,
             document.stored?.storageRef ?? null, document.bytes, document.checksum]
          : [newId('s2doc'), ctx.tenant.tenantId, invoiceId, 'email_body', null, 'text/plain', null, null, null],
      );
      for (const other of payload.other_attachments) {
        await tx.query(
          `INSERT INTO s2_invoice_documents (id, tenant_id, invoice_id, kind, is_invoice_source, filename, mime_type, bytes, text_status)
           VALUES ($1,$2,$3,'other',false,$4,$5,$6,'not_read')`,
          [newId('s2doc'), ctx.tenant.tenantId, invoiceId, other.filename, other.mime_type, other.bytes],
        );
      }
      await addInvoiceEvent(tx, {
        tenantId: ctx.tenant.tenantId,
        invoiceId,
        eventType: 'received',
        actorType: 'system',
        reason: document.kind === 'pdf' ? 'pdf' : 'email_body',
        payload: { message_id: payload.message_id, subject: payload.subject, pdf_count: payload.pdf_count },
      });
    });
    return { kind: 'continue', output: { invoiceId } satisfies PrepareOutput };
  },
};

export type ReadTextOutput = { textStatus: TextStatus; source: 'pdf' | 'email_body'; chars: number; pages: number | null };

/**
 * Reads the document's text on this machine (design §3). A document that
 * cannot be read is not an error: it is an invoice a person must read.
 */
export const readTextStep: Step = {
  name: 'read_text',
  async run(ctx) {
    const { invoiceId } = ctx.outputs.prepare as PrepareOutput;
    const payload = await loadS2Payload(ctx);
    const document = payload.document;

    let result;
    if (document.kind === 'email_body') {
      result = readBodyText(payload.text);
    } else if (!document.stored) {
      result = { status: 'too_large' as const, text: null, pages: null, detail: `${document.bytes} bytes; over the attachment size cap` };
    } else {
      const root = path.resolve(ctx.config.mail.attachmentDir);
      const target = path.resolve(document.stored.storageRef);
      if (!target.startsWith(root)) throw new PermanentError('the stored document is outside the attachment folder');
      let bytes: Buffer;
      try {
        bytes = await readFile(target);
      } catch (error) {
        throw new PermanentError(`the stored PDF cannot be read: ${(error as Error).message}`);
      }
      result = await readPdfText(bytes);
    }

    await ctx.db.query(
      `UPDATE s2_invoice_documents SET text_status = $3, extracted_text = $4, page_count = $5
        WHERE tenant_id = $1 AND invoice_id = $2 AND is_invoice_source`,
      [ctx.tenant.tenantId, invoiceId, result.status, result.text, result.pages],
    );
    await addInvoiceEvent(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      invoiceId,
      eventType: 'text_read',
      actorType: 'system',
      reason: result.status,
      payload: { chars: result.text?.length ?? 0, pages: result.pages, ...(result.detail ? { detail: result.detail } : {}) },
    });
    const output: ReadTextOutput = {
      textStatus: result.status,
      source: document.kind,
      chars: result.text?.length ?? 0,
      pages: result.pages,
    };
    return { kind: 'continue', output };
  },
};

/** The text the checks compare against: what was read from the source document. */
export async function loadSourceText(ctx: Pick<StepContext, 'db' | 'tenant'>, invoiceId: string): Promise<{ text: string; checksum: string | null }> {
  const rows = await ctx.db.query<{ extracted_text: string | null; checksum_sha256: string | null }>(
    `SELECT extracted_text, checksum_sha256 FROM s2_invoice_documents
      WHERE tenant_id = $1 AND invoice_id = $2 AND is_invoice_source`,
    [ctx.tenant.tenantId, invoiceId],
  );
  return { text: rows[0]?.extracted_text ?? '', checksum: rows[0]?.checksum_sha256 ?? null };
}

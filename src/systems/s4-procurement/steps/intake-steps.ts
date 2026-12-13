/**
 * The first three steps of a vendor message (design §5, §6): read the PDF,
 * identify the vendor by code, then ask the model to copy, unless checks 1–3
 * already stop the message (then the model is never called).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { findNotificationsByMessageIds } from '../../../platform/notifications/send-once.ts';
import { readPdfText, type PdfTextResult } from '../../../platform/documents/pdf-text.ts';
import { LlmRouter } from '../../../platform/llm/router.ts';
import type { Step, StepContext } from '../../../platform/orchestration/types.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import { preChecks, type AttachmentFact, type DocumentFact } from '../domain/checks.ts';
import { findCodes } from '../domain/codes.ts';
import { knownKeysOnly, validateVendorExtraction, type VendorReplyExtraction } from '../domain/extraction-schema.ts';
import { identifyVendor, type Identification } from '../domain/identify.ts';
import { QUOTE_PROMPT_VERSION, QUOTE_SYSTEM_PROMPT, buildQuoteRepairPrompt, buildQuoteUserPrompt } from '../prompts/quote-extract-v1.ts';
import { contractProblems } from '../state/contracts.ts';
import { invitationsByAddress, invitationsByCodes, invitationsByIds, messageForRun, purchaseOrdersByCodes } from '../state/messages.ts';
import { S4_NOTIFICATIONS } from '../state/notifications-table.ts';
import type { S4EventPayload } from './ingest-email.ts';
import { eventPayload } from './email.ts';

export type ReadDocumentsOutput = { documents: DocumentFact[]; otherAttachments: AttachmentFact[] };

async function readStored(ctx: StepContext, storageRef: string): Promise<PdfTextResult> {
  const root = path.resolve(ctx.config.mail.attachmentDir);
  const target = path.resolve(storageRef);
  if (!target.startsWith(root)) throw new PermanentError('the stored document is outside the attachment folder');
  let bytes: Buffer;
  try {
    bytes = await readFile(target);
  } catch (error) {
    throw new PermanentError(`the stored PDF cannot be read: ${(error as Error).message}`);
  }
  return readPdfText(bytes);
}

/** The platform PDF reader for every PDF of the message (design §5.1); results kept in s4_message_documents. */
export const readDocumentsStep: Step = {
  name: 'read_documents',
  async run(ctx) {
    const tenantId = ctx.tenant.tenantId;
    const message = await messageForRun(ctx.db, tenantId, ctx.runId);
    const payload = await eventPayload<S4EventPayload>(ctx);
    const documents: DocumentFact[] = [];
    const seen = new Set<string>();
    for (const pdf of payload.pdfs) {
      if (seen.has(pdf.checksum)) continue; // the same file attached twice is one document
      seen.add(pdf.checksum);
      const result: PdfTextResult = pdf.stored
        ? await readStored(ctx, pdf.stored.storageRef)
        : { status: 'too_large', text: null, pages: null, detail: `${pdf.bytes} bytes; over the attachment size cap` };
      const status = result.status === 'not_read' ? 'corrupt' : result.status;
      await ctx.db.query(
        `INSERT INTO s4_message_documents (id, tenant_id, message_id, filename, bytes, sha256, storage_path, text_status, page_count, extracted_text)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (message_id, sha256) DO UPDATE SET text_status = EXCLUDED.text_status, page_count = EXCLUDED.page_count, extracted_text = EXCLUDED.extracted_text`,
        [newId('s4doc'), tenantId, message.id, pdf.filename, pdf.bytes, pdf.checksum, pdf.stored?.storageRef ?? null, status, result.pages, result.text],
      );
      documents.push({ filename: pdf.filename, textStatus: status, text: status === 'ok' ? result.text : null });
    }
    const otherAttachments: AttachmentFact[] = payload.other_attachments.map((a) => ({ filename: a.filename, mimeType: a.mime_type }));
    return { kind: 'continue', output: { documents, otherAttachments } satisfies ReadDocumentsOutput };
  },
};

export type IdentifyOutput = { identification: Identification; purchaseOrderId: string | null; unknownCodes: string[] };

/**
 * Which invitation this message belongs to (design §5.2), by thread and code,
 * before any model is called. Also the first place S4 reads its contracts:
 * a missing S1 or S2 view stops here as a permanent failure, never as "no data".
 */
export const identifyStep: Step = {
  name: 'identify',
  async run(ctx) {
    const tenantId = ctx.tenant.tenantId;
    const problems = await contractProblems(ctx.db);
    if (problems.length > 0) throw new PermanentError(`S4 contract views are broken: ${problems.join('; ')}`);
    const message = await messageForRun(ctx.db, tenantId, ctx.runId);
    const payload = await eventPayload<S4EventPayload>(ctx);
    const { documents } = ctx.outputs.read_documents as ReadDocumentsOutput;

    const threadIds = [payload.in_reply_to, ...payload.references].filter((id): id is string => !!id).map((id) => id.replace(/^<|>$/g, '').toLowerCase());
    const sent = await findNotificationsByMessageIds(ctx.db, S4_NOTIFICATIONS, tenantId, threadIds);
    const threadInvitations = await invitationsByIds(ctx.db, tenantId, [...new Set(sent.map((n) => n.extra.rfq_vendor_id).filter((id): id is string => !!id))]);
    const threadPos = [...new Set(sent.map((n) => n.extra.purchase_order_id).filter((id): id is string => !!id))];

    const text = [payload.subject, payload.text, ...documents.map((d) => d.text)].filter(Boolean).join('\n');
    const codes = findCodes(text);
    const byCode = await invitationsByCodes(ctx.db, tenantId, codes.invitations);
    const pos = await purchaseOrdersByCodes(ctx.db, tenantId, codes.purchaseOrders);
    const byPo = await invitationsByIds(ctx.db, tenantId, pos.map((p) => p.rfq_vendor_id));
    const unknownCodes = [
      ...codes.invitations.filter((code) => !byCode.some((i) => i.code === code)),
      ...codes.purchaseOrders.filter((code) => !pos.some((p) => p.reference_code === code)),
    ];
    const identification = identifyVendor({
      fromAddress: message.from_address,
      threadInvitations,
      codeInvitations: [...byCode, ...byPo],
      unknownCodes,
      addressInvitations: await invitationsByAddress(ctx.db, tenantId, message.from_address),
    });
    const poIds = [...new Set([...threadPos, ...pos.map((p) => p.id)])];
    const purchaseOrderId = poIds.length === 1 ? poIds[0]! : null;
    const invitation = identification.result === 'known' ? identification.invitation : identification.proposed;
    await ctx.db.query(
      `UPDATE s4_messages SET rfq_vendor_id = $3, rfq_vendor_source = $4, sender_verified = $5, purchase_order_id = $6, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, message.id, invitation?.id ?? null, invitation ? identification.source : null, identification.result === 'known', purchaseOrderId],
    );
    if (identification.result === 'known') {
      await ctx.db.query(`UPDATE s4_rfq_vendors SET first_reply_at = COALESCE(first_reply_at, $3), updated_at = now() WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        identification.invitation.id,
        message.received_at,
      ]);
    }
    return { kind: 'continue', output: { identification, purchaseOrderId, unknownCodes } satisfies IdentifyOutput };
  },
};

export type ExtractOutput = { extraction: VendorReplyExtraction | null; errors: string[]; ignoredKeys: string[]; skipped: boolean };

function parseJsonObject(text: string): unknown {
  return JSON.parse(text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()) as unknown;
}

/**
 * The model copies the vendor's words into VendorReplyExtraction (design
 * §5.3), with one repair attempt. Skipped when checks 1–3 stop the message:
 * an unknown sender, an unreadable text or two PDFs never reach the model.
 */
export const extractStep: Step = {
  name: 'extract',
  async run(ctx) {
    const tenantId = ctx.tenant.tenantId;
    const message = await messageForRun(ctx.db, tenantId, ctx.runId);
    const { documents, otherAttachments } = ctx.outputs.read_documents as ReadDocumentsOutput;
    const { identification } = ctx.outputs.identify as IdentifyOutput;
    const pre = preChecks({ identification, subject: message.subject, body: message.body_text, documents, otherAttachments });
    if (pre.stop) return { kind: 'continue', output: { extraction: null, errors: [], ignoredKeys: [], skipped: true } satisfies ExtractOutput };

    const router = new LlmRouter(ctx.llm, { db: ctx.db, tenant: ctx.tenant, runId: ctx.runId, timeoutMs: ctx.config.llm.timeoutMs });
    const user = buildQuoteUserPrompt({ subject: message.subject, body: message.body_text, documents });
    const attempt = async (purpose: string, prompt: string) => {
      const response = await router.call({ purpose, model: ctx.config.llm.model, maxOutputTokens: 1_200, system: QUOTE_SYSTEM_PROMPT, user: prompt });
      let raw: unknown;
      try {
        raw = parseJsonObject(response.text);
      } catch (error) {
        return { value: null, raw: { text: '(not JSON)' } as unknown, errors: [`invalid JSON: ${(error as Error).message}`], ignoredKeys: [] as string[], model: response.model };
      }
      const validated = validateVendorExtraction(raw);
      return validated.ok
        ? { value: validated.value, raw: knownKeysOnly(raw), errors: [] as string[], ignoredKeys: validated.ignoredKeys, model: response.model }
        : { value: null, raw: knownKeysOnly(raw), errors: validated.errors, ignoredKeys: [] as string[], model: response.model };
    };
    const record = async (result: Awaited<ReturnType<typeof attempt>>): Promise<void> => {
      await ctx.db.query(
        `INSERT INTO s4_extractions (id, tenant_id, message_id, attempt, provider, model, prompt_version, raw_output, validated_output, schema_valid, per_field_confidence)
         SELECT $1,$2,$3,COALESCE(MAX(attempt), 0) + 1,'router',$4,$5,$6,$7,$8,$9 FROM s4_extractions WHERE message_id = $3`,
        [
          newId('s4ext'),
          tenantId,
          message.id,
          result.model,
          QUOTE_PROMPT_VERSION,
          JSON.stringify(result.raw ?? {}),
          result.value === null ? null : JSON.stringify(result.value),
          result.value !== null,
          result.value === null ? null : JSON.stringify(result.value.confidence),
        ],
      );
    };
    let result = await attempt('extract', user);
    await record(result);
    if (result.value === null) {
      result = await attempt('extract_repair', `${user}\n\n${buildQuoteRepairPrompt(result.errors)}`);
      await record(result);
    }
    return { kind: 'continue', output: { extraction: result.value, errors: result.errors, ignoredKeys: result.ignoredKeys, skipped: false } satisfies ExtractOutput };
  },
};

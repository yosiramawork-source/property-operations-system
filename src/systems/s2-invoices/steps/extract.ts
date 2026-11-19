import { LlmRouter } from '../../../platform/llm/router.ts';
import type { Step } from '../../../platform/orchestration/types.ts';
import { newId } from '../../../shared/ids.ts';
import { validateInvoiceExtraction, type InvoiceExtraction } from '../domain/extraction-schema.ts';
import {
  INVOICE_PROMPT_VERSION,
  INVOICE_SYSTEM_PROMPT,
  buildInvoiceRepairPrompt,
  buildInvoiceUserPrompt,
} from '../prompts/invoice-extract-v1.ts';
import { addInvoiceEvent } from '../state/invoices.ts';
import { loadS2Payload, loadSourceText, type PrepareOutput, type ReadTextOutput } from './prepare.ts';

export type ExtractOutput = { extraction: InvoiceExtraction | null; errors: string[]; skipped: boolean };

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  return JSON.parse(trimmed) as unknown;
}

/**
 * Turns the document's text into an InvoiceExtraction through the LLM router.
 * One repair attempt on an unusable answer; after that the invoice goes to a
 * person (the check step records `extraction_failed`). Nothing is written to
 * the invoice here: the checks decide what the numbers mean.
 */
export const extractStep: Step = {
  name: 'extract',
  async run(ctx) {
    const { invoiceId } = ctx.outputs.prepare as PrepareOutput;
    const read = ctx.outputs.read_text as ReadTextOutput;
    if (read.textStatus !== 'ok') {
      return { kind: 'continue', output: { extraction: null, errors: [], skipped: true } satisfies ExtractOutput };
    }
    const payload = await loadS2Payload(ctx);
    const source = await loadSourceText(ctx, invoiceId);
    const router = new LlmRouter(ctx.llm, { db: ctx.db, tenant: ctx.tenant, runId: ctx.runId, timeoutMs: ctx.config.llm.timeoutMs });
    const user = buildInvoiceUserPrompt({ subject: payload.subject, documentText: source.text, source: read.source });

    const attempt = async (purpose: string, prompt: string): Promise<{ value: InvoiceExtraction | null; raw: unknown; errors: string[]; model: string }> => {
      const response = await router.call({
        purpose,
        model: ctx.config.llm.model,
        maxOutputTokens: 1500,
        system: INVOICE_SYSTEM_PROMPT,
        user: prompt,
      });
      let raw: unknown;
      try {
        raw = parseJsonObject(response.text);
      } catch (error) {
        return { value: null, raw: { text: response.text.slice(0, 2000) }, errors: [`invalid JSON: ${(error as Error).message}`], model: response.model };
      }
      const validated = validateInvoiceExtraction(raw);
      return validated.ok
        ? { value: validated.value, raw, errors: [], model: response.model }
        : { value: null, raw, errors: validated.errors, model: response.model };
    };

    const record = async (result: Awaited<ReturnType<typeof attempt>>): Promise<void> => {
      await ctx.db.query(
        `INSERT INTO s2_extractions (id, tenant_id, invoice_id, attempt, provider, model, prompt_version, raw_output,
                                     validated_output, schema_valid)
         SELECT $1,$2,$3,COALESCE(MAX(attempt), 0) + 1,'router',$4,$5,$6,$7,$8 FROM s2_extractions WHERE invoice_id = $3`,
        [
          newId('s2ext'),
          ctx.tenant.tenantId,
          invoiceId,
          result.model,
          INVOICE_PROMPT_VERSION,
          JSON.stringify(result.raw ?? {}),
          result.value === null ? null : JSON.stringify(result.value),
          result.value !== null,
        ],
      );
    };

    let result = await attempt('extract', user);
    await record(result);
    if (result.value === null) {
      result = await attempt('extract_repair', `${user}\n\n${buildInvoiceRepairPrompt(result.errors)}`);
      await record(result);
    }

    await addInvoiceEvent(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      invoiceId,
      eventType: 'extracted',
      actorType: 'system',
      reason: result.value ? `${ctx.config.llm.mode}:${ctx.config.llm.model}` : 'extraction_failed',
      payload: result.value
        ? { document_type: result.value.document_type, confidence: result.value.confidence }
        : { errors: result.errors.slice(0, 10) },
    });
    const output: ExtractOutput = { extraction: result.value, errors: result.errors, skipped: false };
    return { kind: 'continue', output };
  },
};

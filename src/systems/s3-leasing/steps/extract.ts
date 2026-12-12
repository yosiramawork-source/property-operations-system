import { LlmRouter } from '../../../platform/llm/router.ts';
import type { Step } from '../../../platform/orchestration/types.ts';
import { newId } from '../../../shared/ids.ts';
import {
  keepWrittenValues,
  knownKeysOnly,
  validateLeasingExtraction,
  type IgnoredValue,
  type LeasingInquiryExtraction,
} from '../domain/extraction-schema.ts';
import { sourceText, textUsable } from '../domain/text.ts';
import {
  LEASING_PROMPT_VERSION,
  LEASING_SYSTEM_PROMPT,
  buildLeasingRepairPrompt,
  buildLeasingUserPrompt,
} from '../prompts/leasing-extract-v1.ts';
import { addLeadEvent } from '../state/events.ts';
import { inquiryForRun } from '../state/inquiries.ts';

export type ExtractOutput = {
  /** After the "written in the email" filter; null when the text was not sent or the answer was unusable twice. */
  extraction: LeasingInquiryExtraction | null;
  errors: string[];
  ignored: IgnoredValue[];
  ignoredKeys: string[];
  skipped: boolean;
};

function parseJsonObject(text: string): unknown {
  return JSON.parse(text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()) as unknown;
}

/**
 * Inquiry Extractor (design §4): the email to a validated object through the
 * LLM router, with one repair attempt. Writes nothing but its own record: the
 * checks decide what the values mean. Text that is empty or over 20,000
 * characters is never sent to the model (check 1 queues it).
 */
export const extractStep: Step = {
  name: 'extract',
  async run(ctx) {
    const inquiry = await inquiryForRun(ctx.db, ctx.tenant.tenantId, ctx.runId);
    const source = sourceText(inquiry.subject, inquiry.body_text);
    if (!textUsable(source).usable) {
      return { kind: 'continue', output: { extraction: null, errors: [], ignored: [], ignoredKeys: [], skipped: true } satisfies ExtractOutput };
    }
    const router = new LlmRouter(ctx.llm, { db: ctx.db, tenant: ctx.tenant, runId: ctx.runId, timeoutMs: ctx.config.llm.timeoutMs });
    const user = buildLeasingUserPrompt({ subject: inquiry.subject, body: inquiry.body_text });

    const attempt = async (purpose: string, prompt: string) => {
      const response = await router.call({ purpose, model: ctx.config.llm.model, maxOutputTokens: 800, system: LEASING_SYSTEM_PROMPT, user: prompt });
      let raw: unknown;
      try {
        raw = parseJsonObject(response.text);
      } catch (error) {
        return { value: null, raw: { text: '(not JSON)' }, errors: [`invalid JSON: ${(error as Error).message}`], ignoredKeys: [] as string[], model: response.model };
      }
      const validated = validateLeasingExtraction(raw);
      return validated.ok
        ? { value: validated.value, raw: knownKeysOnly(raw), errors: [] as string[], ignoredKeys: validated.ignoredKeys, model: response.model }
        : { value: null, raw: knownKeysOnly(raw), errors: validated.errors, ignoredKeys: [] as string[], model: response.model };
    };

    const record = async (result: Awaited<ReturnType<typeof attempt>>): Promise<void> => {
      await ctx.db.query(
        `INSERT INTO s3_extractions (id, tenant_id, inquiry_id, attempt, provider, model, prompt_version, raw_output, validated_output,
                                     schema_valid, per_field_confidence)
         SELECT $1,$2,$3,COALESCE(MAX(attempt), 0) + 1,'router',$4,$5,$6,$7,$8,$9 FROM s3_extractions WHERE inquiry_id = $3`,
        [
          newId('s3ext'),
          ctx.tenant.tenantId,
          inquiry.id,
          result.model,
          LEASING_PROMPT_VERSION,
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
      result = await attempt('extract_repair', `${user}\n\n${buildLeasingRepairPrompt(result.errors)}`);
      await record(result);
    }
    const kept = result.value ? keepWrittenValues(result.value, source) : null;
    await addLeadEvent(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      inquiryId: inquiry.id,
      eventType: 'extracted',
      actorType: 'system',
      reason: kept ? `${ctx.config.llm.mode}:${ctx.config.llm.model}` : 'extraction_failed',
      payload: kept
        ? { inquiry_kind: kept.value.inquiry_kind, confidence: kept.value.confidence, ignored: kept.ignored, ignored_keys: result.ignoredKeys }
        : { errors: result.errors.slice(0, 10) },
    });
    const output: ExtractOutput = {
      extraction: kept?.value ?? null,
      errors: result.errors,
      ignored: kept?.ignored ?? [],
      ignoredKeys: result.ignoredKeys,
      skipped: false,
    };
    return { kind: 'continue', output };
  },
};

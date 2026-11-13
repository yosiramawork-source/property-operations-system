import { LlmRouter } from '../../../platform/llm/router.ts';
import { ValidationError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { Step } from '../../../platform/orchestration/types.ts';
import {
  EXTRACT_PROMPT_VERSION,
  EXTRACT_SYSTEM_PROMPT,
  buildExtractUserPrompt,
  buildRepairPrompt,
} from '../prompts/extract-v1.ts';
import {
  applyMissingFields,
  validateExtraction,
  type MaintenanceExtraction,
} from '../domain/extraction-schema.ts';
import { addTimelineEvent } from '../domain/status.ts';
import { loadEventPayload, loadRequest, loadSourceText } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  return JSON.parse(trimmed) as unknown;
}

async function recordExtraction(
  ctx: Parameters<Step['run']>[0],
  requestId: string,
  input: {
    attempt: number;
    model: string;
    raw: unknown;
    validated: MaintenanceExtraction | null;
    valid: boolean;
    confidence: Record<string, number> | null;
  },
): Promise<void> {
  const count = await ctx.db.query<{ next: string }>(
    'SELECT COALESCE(MAX(attempt), 0) + 1 AS next FROM s1_extractions WHERE request_id = $1',
    [requestId],
  );
  const attempt = Number(count[0]?.next ?? 1);
  await ctx.db.query(
    `INSERT INTO s1_extractions (id, tenant_id, request_id, attempt, provider, model, prompt_version,
                                 raw_output, validated_output, schema_valid, per_field_confidence)
     VALUES ($1,$2,$3,$4,'router',$5,$6,$7,$8,$9,$10)`,
    [
      newId('s1ext'),
      ctx.tenant.tenantId,
      requestId,
      attempt,
      input.model,
      EXTRACT_PROMPT_VERSION,
      JSON.stringify(input.raw ?? {}),
      input.validated === null ? null : JSON.stringify(input.validated),
      input.valid,
      input.confidence === null ? null : JSON.stringify(input.confidence),
    ],
  );
}

/**
 * Turns free text into a validated object. One repair attempt on invalid JSON,
 * then a human gets it. A valid object is still not trusted blindly: references
 * that are not in the source text are discarded by `validateExtraction`.
 */
export const extractStep: Step = {
  name: 'extract',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput | undefined;
    if (!prepare) throw new Error('extract step ran without prepare output');

    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);
    const payload = await loadEventPayload(ctx.db, ctx.eventId);
    // Grounding is checked against everything the reporter wrote, subject included:
    // the model reads the subject too, and a property named only there is real.
    const sourceText = await loadSourceText(ctx.db, request, payload);
    const router = new LlmRouter(ctx.llm, {
      db: ctx.db,
      tenant: ctx.tenant,
      runId: ctx.runId,
      timeoutMs: ctx.config.llm.timeoutMs,
    });

    const messages = {
      system: EXTRACT_SYSTEM_PROMPT,
      user: buildExtractUserPrompt({
        subject: payload.subject,
        text: request.description_raw,
        receivedAt: payload.received_at,
      }),
    };

    const first = await router.call({
      purpose: 'extract',
      model: ctx.config.llm.model,
      maxOutputTokens: 700,
      ...messages,
    });

    let raw: unknown = null;
    let parsed: MaintenanceExtraction | null = null;
    let errors: string[] = [];

    try {
      raw = parseJsonObject(first.text);
      const result = validateExtraction(raw, sourceText);
      if (result.ok) {
        parsed = result.value;
      } else {
        errors = result.errors;
      }
    } catch (error) {
      errors = [`invalid JSON: ${(error as Error).message}`];
    }

    await recordExtraction(ctx, request.id, {
      attempt: 1,
      model: first.model,
      raw,
      validated: parsed,
      valid: parsed !== null,
      confidence: parsed?.confidence ?? null,
    });

    if (parsed === null) {
      const repair = await router.call({
        purpose: 'extract_repair',
        model: ctx.config.llm.model,
        maxOutputTokens: 700,
        system: messages.system,
        user: `${messages.user}\n\n${buildRepairPrompt(errors)}`,
      });
      let repaired: MaintenanceExtraction | null = null;
      try {
        const candidate = parseJsonObject(repair.text);
        const result = validateExtraction(candidate, sourceText);
        repaired = result.ok ? result.value : null;
        if (!result.ok) errors = result.errors;
      } catch (error) {
        errors = [`invalid JSON on repair: ${(error as Error).message}`];
      }
      await recordExtraction(ctx, request.id, {
        attempt: 2,
        model: repair.model,
        raw: (() => {
          try {
            return parseJsonObject(repair.text);
          } catch {
            return { text: repair.text.slice(0, 2000) };
          }
        })(),
        validated: repaired,
        valid: repaired !== null,
        confidence: repaired?.confidence ?? null,
      });

      if (repaired === null) {
        return {
          kind: 'wait_human',
          reason: 'low_confidence',
          summary: `Extraction failed schema validation for ${request.reference_code}: ${errors.join('; ').slice(0, 300)}`,
          proposed: { reference_code: request.reference_code, errors },
        };
      }
      parsed = repaired;
    }

    const extraction = applyMissingFields(parsed);
    const confidence = Math.min(
      extraction.confidence.issue_category ?? 0,
      extraction.confidence.property_reference ?? 0,
    );

    await ctx.db.query(
      `UPDATE s1_requests
          SET issue_category = $3,
              description_normalized = $4,
              urgency = $5,
              urgency_source = 'model',
              confidence_score = $6::numeric,
              updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [
        ctx.tenant.tenantId,
        request.id,
        extraction.issue_category,
        extraction.description_normalized.slice(0, 500),
        extraction.urgency,
        confidence.toFixed(3),
      ],
    );

    const relation = extraction.reporter.relation;
    if (relation !== 'unknown' && payload.from.address) {
      const existing = await ctx.db.query<{ id: string }>(
        'SELECT id FROM s1_contacts WHERE tenant_id = $1 AND lower(email) = lower($2)',
        [ctx.tenant.tenantId, payload.from.address],
      );
      let contactId = existing[0]?.id;
      if (!contactId) {
        contactId = newId('s1con');
        await ctx.db.query(
          `INSERT INTO s1_contacts (id, tenant_id, role, name, email)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
          [contactId, ctx.tenant.tenantId, relation, extraction.reporter.name, payload.from.address],
        );
      }
      await ctx.db.query('UPDATE s1_requests SET reporter_contact_id = $3 WHERE tenant_id = $1 AND id = $2', [
        ctx.tenant.tenantId,
        request.id,
        contactId,
      ]);
    }

    await addTimelineEvent(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      requestId: request.id,
      eventType: 'extracted',
      actorType: 'system',
      reason: `${ctx.config.llm.mode}:${ctx.config.llm.model}`,
      payload: {
        issue_category: extraction.issue_category,
        urgency_proposed: extraction.urgency,
        confidence,
        missing_fields: extraction.missing_fields,
      },
    });

    return { kind: 'continue', output: { extraction } };
  },
};

export type ExtractOutput = { extraction: MaintenanceExtraction };

export function requireExtraction(outputs: Record<string, unknown>): MaintenanceExtraction {
  const output = outputs.extract as ExtractOutput | undefined;
  if (!output?.extraction) throw new ValidationError('extraction missing from pipeline output');
  return output.extraction;
}

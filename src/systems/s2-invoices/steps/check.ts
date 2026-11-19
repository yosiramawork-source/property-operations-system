import type { Step, StepContext } from '../../../platform/orchestration/types.ts';
import {
  evaluateChecks,
  fieldsFromExtraction,
  gate,
  type CheckResult,
  type GateDecision,
  type InvoiceFields,
  type TextStatus,
} from '../domain/checks.ts';
import { loadS2Config, type S2Config } from '../domain/config.ts';
import { findMrReferences } from '../domain/normalize.ts';
import { gatherFacts } from '../state/facts.ts';
import { addInvoiceEvent, loadInvoice, nextCheckRound, recordChecks, saveFields } from '../state/invoices.ts';
import type { ExtractOutput } from './extract.ts';
import { loadS2Payload, loadSourceText, type PrepareOutput, type ReadTextOutput } from './prepare.ts';
import type { S2EventPayload } from './ingest-email.ts';

export type CheckOutput = {
  decision: GateDecision;
  round: number;
  /** The fields as read in round 1: the base a person's correction is applied to. */
  fields: InvoiceFields | null;
  vendorId: string | null;
  results: CheckResult[];
};

/**
 * Where an MR reference may come from (design §9.1): the document first; the
 * subject and body only when the document names none and the email carried at
 * most one PDF, so a cover note cannot point two invoices at the same job.
 */
export function mrSearchText(documentText: string, payload: Pick<S2EventPayload, 'subject' | 'text' | 'pdf_count' | 'document'>): string {
  if (findMrReferences(documentText).length > 0 || payload.pdf_count > 1) return documentText;
  const extra = payload.document.kind === 'pdf' ? [payload.subject, payload.text] : [payload.subject];
  return [documentText, ...extra.filter((value): value is string => Boolean(value))].join('\n');
}

/** One evaluation round: gather facts, run the checks, store what was decided. Used by `check` and by corrections. */
export async function runCheckRound(
  ctx: Pick<StepContext, 'db' | 'tenant'>,
  input: {
    invoiceId: string;
    textStatus: TextStatus;
    extractionValid: boolean;
    fields: InvoiceFields | null;
    config: S2Config;
    vendorChosenId?: string | null;
  },
): Promise<{ decision: GateDecision; round: number; results: CheckResult[]; vendorId: string | null }> {
  const invoice = await loadInvoice(ctx.db, ctx.tenant.tenantId, input.invoiceId);
  const source = await loadSourceText(ctx, input.invoiceId);
  const facts = await gatherFacts(ctx.db, {
    tenantId: ctx.tenant.tenantId,
    timezone: ctx.tenant.timezone,
    invoice,
    fields: input.fields,
    config: input.config,
    sourceChecksum: source.checksum,
    vendorChosenId: input.vendorChosenId ?? null,
  });
  const evaluation = evaluateChecks({
    textStatus: input.textStatus,
    sourceText: source.text,
    extractionValid: input.extractionValid,
    fields: input.fields,
    facts,
    config: input.config,
  });
  const decision = gate(evaluation.results, facts);
  const round = await nextCheckRound(ctx.db, input.invoiceId);
  const reasons = decision.kind === 'review' ? decision.reasons : [];
  await ctx.db.tx(async (tx) => {
    await saveFields(tx, {
      tenantId: ctx.tenant.tenantId,
      invoiceId: input.invoiceId,
      fields: input.fields,
      vendorId: evaluation.vendor?.id ?? null,
      reviewReasons: reasons,
    });
    await recordChecks(tx, { tenantId: ctx.tenant.tenantId, invoiceId: input.invoiceId, round, results: evaluation.results });
    await addInvoiceEvent(tx, {
      tenantId: ctx.tenant.tenantId,
      invoiceId: input.invoiceId,
      eventType: 'checked',
      actorType: 'system',
      reason: decision.kind,
      payload: { round, ...(decision.kind === 'review' ? { reasons } : {}), ...(decision.kind === 'duplicate' ? { of: decision.of, why: decision.why } : {}) },
    });
  });
  return { decision, round, results: evaluation.results, vendorId: evaluation.vendor?.id ?? null };
}

/**
 * The sixteen checks and the gate, round 1. Writes no status: `resolve_decision`
 * applies the outcome, so a resumed run sees the same decision instead of
 * deciding again.
 */
export const checkStep: Step = {
  name: 'check',
  async run(ctx) {
    const { invoiceId } = ctx.outputs.prepare as PrepareOutput;
    const read = ctx.outputs.read_text as ReadTextOutput;
    const extract = ctx.outputs.extract as ExtractOutput;
    const config = await loadS2Config(ctx.db, ctx.tenant.tenantId);
    const payload = await loadS2Payload(ctx);
    const source = await loadSourceText(ctx, invoiceId);

    const fields = extract.extraction ? fieldsFromExtraction(extract.extraction, mrSearchText(source.text, payload), config) : null;
    const outcome = await runCheckRound(ctx, {
      invoiceId,
      textStatus: read.textStatus,
      extractionValid: extract.extraction !== null,
      fields,
      config,
    });
    const output: CheckOutput = { ...outcome, fields };
    return { kind: 'continue', output };
  },
};

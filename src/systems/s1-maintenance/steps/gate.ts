import type { Step } from '../../../platform/orchestration/types.ts';
import { loadS1Config } from '../domain/system-config.ts';
import { requiredQuestions, triage, type GateDecision } from '../domain/triage.ts';
import type { MaintenanceExtraction } from '../domain/extraction-schema.ts';
import { loadRequest } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';
import { requireExtraction } from './extract.ts';
import type { DuplicateCandidate } from '../domain/duplicate.ts';
import type { PropertyMatchResult } from '../domain/property-match.ts';

/**
 * Decides, deterministically, whether this request can proceed without a
 * human. It writes no status: `resolve_decision` applies the outcome, so a
 * resumed run sees the same decision instead of re-deciding.
 */
export const gateStep: Step = {
  name: 'gate',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput;
    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);
    const extraction = requireExtraction(ctx.outputs);
    const match = (ctx.outputs.match_property as { match: PropertyMatchResult }).match;
    const duplicates = (ctx.outputs.detect_duplicate as { candidates: DuplicateCandidate[] }).candidates;
    const config = await loadS1Config(ctx.db, ctx.tenant.tenantId);

    // A field is no longer "missing" once the system has resolved it: a unit
    // match identifies the property even when the reporter never named it.
    const satisfied = new Set<string>();
    if (match.propertyId !== null) satisfied.add('property_reference');
    if (request.unit_reference) satisfied.add('unit_reference');
    const effectiveMissing = extraction.missing_fields.filter((field) => !satisfied.has(field));

    const decision = triage({
      extraction: { ...extraction, missing_fields: effectiveMissing },
      property: match,
      duplicates,
      thresholds: { category: config.thresholds.category, property: config.thresholds.property },
    });

    const questions = decision.kind === 'needs_info' ? requiredQuestions(decision.missing) : [];

    return {
      kind: 'continue',
      output: {
        decision,
        questions,
        reference_code: request.reference_code,
        duplicate_candidates: duplicates,
        match,
        extraction,
      },
    };
  },
};

export type GateOutput = {
  decision: GateDecision;
  questions: string[];
  reference_code: string;
  duplicate_candidates: DuplicateCandidate[];
  match: PropertyMatchResult;
  extraction: MaintenanceExtraction;
};

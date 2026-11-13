import { z } from 'zod';
import { ISSUE_CATEGORIES, URGENCIES } from './extraction-schema.ts';

/**
 * What a coordinator may send with a HITL decision. The fields the pipeline
 * acts on are typed; anything else (a free-text reason, a note) passes through
 * untouched and is kept for the audit trail.
 *
 * Validated twice on purpose: at the HTTP edge, so a typo is a 400 for the
 * person who made it, and again in `resolve_decision`, because the edge is not
 * the only caller of `decideTask`.
 */
export const DecisionPayloadSchema = z.looseObject({
  property_id: z.string().min(1).max(100).nullable().optional(),
  unit_reference: z.string().min(1).max(100).nullable().optional(),
  issue_category: z.enum(ISSUE_CATEGORIES).optional(),
  urgency: z.enum(URGENCIES).optional(),
  merge_into: z.string().min(1).max(100).optional(),
});

export type DecisionPayload = z.infer<typeof DecisionPayloadSchema>;

export function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.') || 'payload'}: ${issue.message}`).join('; ');
}

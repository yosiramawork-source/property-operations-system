import { z } from 'zod';
import { NOT_A_LEAD_REASONS } from './lead-status.ts';

/**
 * What a person can send back for an S3 review task (design §10). The same
 * shape arrives from the pages and from the JSON API, and is checked again in
 * `resolve_decision` before anything is written.
 */
export const S3DecisionPayloadSchema = z
  .object({
    reason_code: z.enum(NOT_A_LEAD_REASONS).optional(),
    note: z.string().max(2000).optional(),
    /** A listed listing of this tenant: the unit the email is about. */
    listing_id: z.string().min(1).max(100).optional(),
    contact_name: z.string().trim().min(1).max(100).optional(),
    /** Must be written in this email, in a header or the body. */
    reply_address: z.string().trim().toLowerCase().pipe(z.string().email()).optional(),
  })
  .strict();

export type S3DecisionPayload = z.infer<typeof S3DecisionPayloadSchema>;

export const S3DecisionSchema = z.object({
  decision: z.enum(['approve', 'edit', 'reject']),
  payload: S3DecisionPayloadSchema.default({}),
});

export type S3Decision = z.infer<typeof S3DecisionSchema>;

/** The parts of a decision that can be checked without the database. Null when acceptable. */
export function decisionShapeProblem(decision: S3Decision): string | null {
  const payload = decision.payload;
  if (decision.decision === 'reject') {
    if (!payload.reason_code) return 'a reason is required: why is this not a rental enquiry?';
    if (!payload.note || payload.note.trim().length < 3) return 'write a short note';
  }
  if (decision.decision === 'edit' && !payload.listing_id && !payload.contact_name && !payload.reply_address) {
    return 'nothing to correct was sent: choose a unit, a name or a reply address';
  }
  if (decision.decision !== 'reject' && payload.reason_code) return 'a reason code belongs to a rejection';
  return null;
}

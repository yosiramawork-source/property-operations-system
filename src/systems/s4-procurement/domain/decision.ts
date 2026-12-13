import { z } from 'zod';

/** What a person may decide about a vendor message (design §9). */
export const REJECT_REASONS = ['vendor_declined', 'vendor_question', 'po_answer', 'late_quote', 'not_related'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date is written YYYY-MM-DD');

export const MessageDecisionPayloadSchema = z
  .object({
    rfq_vendor_id: z.string().trim().min(1).optional(),
    total_minor: z.number().int().positive().optional(),
    tax_status: z.enum(['included', 'excluded', 'not_stated']).optional(),
    available_from: isoDate.nullable().optional(),
    valid_until: isoDate.nullable().optional(),
    reason_code: z.enum(REJECT_REASONS).optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();

export type MessageDecisionPayload = z.infer<typeof MessageDecisionPayloadSchema>;

export const MessageDecisionSchema = z.object({
  decision: z.enum(['approve', 'edit', 'reject']),
  payload: MessageDecisionPayloadSchema.default({}),
});

export type MessageDecision = z.infer<typeof MessageDecisionSchema>;

const EDIT_FIELDS = ['rfq_vendor_id', 'total_minor', 'tax_status', 'available_from', 'valid_until'] as const;

/** Shape rules zod cannot say: what each decision needs and may carry. */
export function decisionShapeProblem(input: MessageDecision): string | null {
  const payload = input.payload;
  const edits = EDIT_FIELDS.filter((field) => payload[field] !== undefined);
  if (input.decision === 'reject') {
    if (!payload.reason_code) return 'a rejection needs a reason_code';
    if (edits.length > 0 && !(payload.reason_code === 'vendor_declined' && edits.length === 1 && edits[0] === 'rfq_vendor_id')) {
      return 'a rejection carries no corrections (only the invitation, for vendor_declined)';
    }
    return null;
  }
  if (payload.reason_code) return 'only a rejection has a reason_code';
  if (input.decision === 'edit' && edits.length === 0) return 'an edit needs at least one correction';
  if (input.decision === 'approve' && edits.length > 0) return 'corrections are an edit, not an approval';
  return null;
}

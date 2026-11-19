import { z } from 'zod';

/**
 * What a person can send back for an S2 review task (design §11). The same
 * shape arrives from the pages and from any other path, and is checked again
 * in `resolve_decision` before anything is written.
 */
export const REJECT_REASON_CODES = ['not_an_invoice', 'out_of_scope', 'duplicate', 'wrong_vendor', 'other'] as const;
export type RejectReasonCode = (typeof REJECT_REASON_CODES)[number];

export const S2DecisionPayloadSchema = z
  .object({
    work_order_id: z.string().min(1).max(100).optional(),
    mr_reference: z.string().min(1).max(50).optional(),
    vendor_id: z.string().min(1).max(100).optional(),
    invoice_number: z.string().min(1).max(100).optional(),
    invoice_date: z.string().min(1).max(50).optional(),
    due_date: z.string().min(1).max(50).optional(),
    currency: z.string().length(3).optional(),
    subtotal_minor: z.number().int().nonnegative().optional(),
    tax_minor: z.number().int().nonnegative().optional(),
    total_minor: z.number().int().positive().optional(),
    reason_code: z.enum(REJECT_REASON_CODES).optional(),
    note: z.string().max(2000).optional(),
    duplicate_of: z.string().min(1).max(100).optional(),
  })
  .strict();

export type S2DecisionPayload = z.infer<typeof S2DecisionPayloadSchema>;

export const S2DecisionSchema = z.object({
  decision: z.enum(['approve', 'edit', 'reject']),
  payload: S2DecisionPayloadSchema.default({}),
});

export type S2Decision = z.infer<typeof S2DecisionSchema>;

/** The parts of a decision that can be checked without the database. Null when acceptable. */
export function decisionShapeProblem(decision: S2Decision): string | null {
  const payload = decision.payload;
  if (decision.decision === 'approve' && !payload.work_order_id && !payload.mr_reference) {
    return 'choose the work order this invoice is for (or reject the invoice)';
  }
  if (decision.decision === 'reject') {
    if (!payload.reason_code) return 'a reason is required to reject an invoice';
    if (!payload.note || payload.note.trim().length < 3) return 'write a short note: why is it rejected?';
    if (payload.reason_code === 'duplicate' && !payload.duplicate_of) return 'name the original invoice this one duplicates';
  }
  if (decision.decision === 'edit') {
    const edits = ['vendor_id', 'invoice_number', 'invoice_date', 'due_date', 'currency', 'subtotal_minor', 'tax_minor', 'total_minor', 'mr_reference'];
    if (!edits.some((key) => (payload as Record<string, unknown>)[key] !== undefined)) return 'nothing to correct was sent';
  }
  return null;
}

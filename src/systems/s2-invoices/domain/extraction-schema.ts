import { z } from 'zod';

/**
 * What the model must return for one invoice (S2 design §4). Amounts and dates
 * are strings exactly as written: the model copies, code interprets.
 */
const text = (max: number) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().max(max));

const nullableText = (max: number) =>
  z
    .union([z.string(), z.null()])
    .transform((value) => (value === null || value.trim() === '' ? null : value.trim()))
    .pipe(z.union([z.string().max(max), z.null()]));

export const InvoiceExtractionSchema = z.object({
  document_type: z.enum(['invoice', 'credit_note', 'quote', 'statement', 'receipt', 'other']),
  vendor_name: nullableText(200),
  invoice_number: nullableText(100),
  invoice_date_as_written: nullableText(50),
  due_date_as_written: nullableText(50),
  currency_as_written: nullableText(10),
  amounts_as_written: z.object({
    subtotal: nullableText(40),
    tax: nullableText(40),
    total: nullableText(40),
  }),
  lines: z
    .array(
      z.object({
        description: text(500),
        quantity: nullableText(40),
        unit_price: nullableText(40),
        amount: nullableText(40),
      }),
    )
    .max(200)
    .default([]),
  work_order_references: z.array(text(50)).max(20).default([]),
  property_reference: nullableText(300),
  confidence: z.record(z.string(), z.number().min(0).max(1)).default({}),
});

export type InvoiceExtraction = z.infer<typeof InvoiceExtractionSchema>;

export type ExtractionValidation = { ok: true; value: InvoiceExtraction } | { ok: false; errors: string[] };

export function validateInvoiceExtraction(raw: unknown): ExtractionValidation {
  const parsed = InvoiceExtractionSchema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`),
  };
}

import { z } from 'zod';

/**
 * What the model returns for one vendor email (design §5.3). The model copies;
 * code decides. There is deliberately no field for advice, a score, a ranking
 * or a summary (rules §2.6), and none for a bank account (rules §7.4).
 */
const copied = (max: number) => z.string().trim().max(max).nullable().transform((value) => (value === '' ? null : value));

export const VendorReplyExtractionSchema = z.object({
  message_kind: z.enum(['quote', 'decline', 'question', 'po_answer', 'other']),
  total_as_written: copied(40),
  subtotal_as_written: copied(40),
  tax_as_written: copied(40),
  lines: z
    .array(
      z.object({
        description: z.string().trim().max(300),
        quantity: copied(20),
        unit_price: copied(40),
        amount: copied(40),
      }),
    )
    .max(30),
  currency_as_written: copied(10),
  tax_statement_as_written: copied(120),
  price_condition_as_written: copied(300),
  available_from_as_written: copied(60),
  valid_until_as_written: copied(60),
  confidence: z.object({ message_kind: z.number().min(0).max(1) }),
});

export type VendorReplyExtraction = z.infer<typeof VendorReplyExtractionSchema>;

export const EXTRACTION_FIELDS = Object.keys(VendorReplyExtractionSchema.shape);

export type ValidatedExtraction =
  | { ok: true; value: VendorReplyExtraction; ignoredKeys: string[] }
  | { ok: false; errors: string[] };

/**
 * Zod validation. Keys the schema does not know are dropped, never stored: a
 * model that adds "recommendation" or "bank_account" does not get it into the
 * database through the back door. Their names are reported.
 */
export function validateVendorExtraction(raw: unknown): ValidatedExtraction {
  const parsed = VendorReplyExtractionSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'output'}: ${issue.message}`) };
  }
  const ignoredKeys = raw && typeof raw === 'object' ? Object.keys(raw).filter((key) => !EXTRACTION_FIELDS.includes(key)) : [];
  return { ok: true, value: parsed.data, ignoredKeys };
}

/** Only the known keys of a raw model answer: what may be kept for investigation in `raw_output`. */
export function knownKeysOnly(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return Object.fromEntries(Object.entries(raw).filter(([key]) => EXTRACTION_FIELDS.includes(key)));
}

/** The JSON shape given to the model with the prompt. */
export const EXTRACTION_JSON_SHAPE = `{
  "message_kind": "quote" | "decline" | "question" | "po_answer" | "other",
  "total_as_written": string | null,
  "subtotal_as_written": string | null,
  "tax_as_written": string | null,
  "lines": [{ "description": string, "quantity": string | null, "unit_price": string | null, "amount": string | null }],
  "currency_as_written": string | null,
  "tax_statement_as_written": string | null,
  "price_condition_as_written": string | null,
  "available_from_as_written": string | null,
  "valid_until_as_written": string | null,
  "confidence": { "message_kind": number }
}`;

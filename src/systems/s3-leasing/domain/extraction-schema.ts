import { z } from 'zod';
import { writtenIn } from './text.ts';

/**
 * What the model returns for one email (design §4). The model copies; code
 * decides. There is deliberately no field for a summary and none for a
 * personal characteristic (family, age, religion, disability, origin, sex,
 * source of income, assistance animal): rules §2.
 */
const copied = (max: number) => z.string().trim().max(max).nullable().transform((value) => (value === '' ? null : value));

export const LeasingInquiryExtractionSchema = z.object({
  inquiry_kind: z.enum(['rental_inquiry', 'maintenance', 'other']),
  listing_codes_as_written: z.array(z.string().trim().min(1).max(20)).max(10),
  property_reference_as_written: copied(120),
  unit_reference_as_written: copied(120),
  contact_name_as_written: copied(100),
  contact_phone_as_written: copied(30),
  contact_email_as_written: copied(120),
  move_in_as_written: copied(120),
  viewing_preference_as_written: copied(120),
  confidence: z.object({ inquiry_kind: z.number().min(0).max(1) }),
});

export type LeasingInquiryExtraction = z.infer<typeof LeasingInquiryExtractionSchema>;

export const EXTRACTION_FIELDS = Object.keys(LeasingInquiryExtractionSchema.shape);

export type ValidatedExtraction =
  | { ok: true; value: LeasingInquiryExtraction; ignoredKeys: string[] }
  | { ok: false; errors: string[] };

/**
 * Zod validation. Keys the schema does not know are dropped, never stored:
 * a model that adds "family_size" or "summary" must not get it into the
 * database through the back door (rules §2.2). Their names are reported.
 */
export function validateLeasingExtraction(raw: unknown): ValidatedExtraction {
  const parsed = LeasingInquiryExtractionSchema.safeParse(raw);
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

export type IgnoredValue = { field: string; reason: 'not_written' | 'bad_shape' };

const PHONE = /^[0-9 +()-]+$/;
const WRITTEN_FIELDS = [
  'property_reference_as_written',
  'unit_reference_as_written',
  'contact_name_as_written',
  'contact_phone_as_written',
  'contact_email_as_written',
  'move_in_as_written',
  'viewing_preference_as_written',
] as const;

/**
 * Drops every value that is not literally written in the email (design §4
 * rule 2), and phone numbers with anything but digits, spaces and + ( ) -
 * (rule 3). A dropped value is recorded as `model_value_ignored`, like the
 * invented MR numbers of S2.
 */
export function keepWrittenValues(extraction: LeasingInquiryExtraction, source: string): { value: LeasingInquiryExtraction; ignored: IgnoredValue[] } {
  const ignored: IgnoredValue[] = [];
  const value: LeasingInquiryExtraction = { ...extraction, listing_codes_as_written: [] };
  for (const code of extraction.listing_codes_as_written) {
    if (writtenIn(code, source)) value.listing_codes_as_written.push(code);
    else ignored.push({ field: 'listing_codes_as_written', reason: 'not_written' });
  }
  for (const field of WRITTEN_FIELDS) {
    const current = extraction[field];
    if (current === null) continue;
    if (field === 'contact_phone_as_written' && !PHONE.test(current)) {
      value[field] = null;
      ignored.push({ field, reason: 'bad_shape' });
    } else if (!writtenIn(current, source)) {
      value[field] = null;
      ignored.push({ field, reason: 'not_written' });
    }
  }
  return { value, ignored };
}

import { z } from 'zod';
import { collapseWhitespace, normalizeAddress } from '../../../shared/text.ts';

export const ISSUE_CATEGORIES = [
  'plumbing',
  'electrical',
  'hvac',
  'appliance',
  'structural',
  'pest',
  'safety',
  'cleaning',
  'other',
] as const;

export const URGENCIES = ['emergency', 'urgent', 'routine'] as const;

export type IssueCategory = (typeof ISSUE_CATEGORIES)[number];
export type Urgency = (typeof URGENCIES)[number];

export const REPORTER_RELATIONS = ['tenant', 'owner', 'staff', 'unknown'] as const;

const ExtractionSchema = z.object({
  property_reference: z.string().min(1).nullable(),
  unit_reference: z.string().min(1).nullable(),
  issue_category: z.enum(ISSUE_CATEGORIES),
  description_normalized: z.string().min(1).max(500),
  urgency: z.enum(URGENCIES),
  access_notes: z.string().nullable(),
  reporter: z.object({
    name: z.string().nullable(),
    contact: z.string().nullable(),
    relation: z.enum(REPORTER_RELATIONS),
  }),
  media_refs: z.array(z.string()).default([]),
  missing_fields: z.array(z.string()).default([]),
  confidence: z.record(z.string(), z.number().min(0).max(1)),
});

export type MaintenanceExtraction = z.infer<typeof ExtractionSchema>;

export type ValidationResult =
  | { ok: true; value: MaintenanceExtraction }
  | { ok: false; errors: string[] };

/**
 * Model output is data, never truth: it is validated against the schema, and
 * any reference that does not appear in the source text is discarded. That is
 * the cheap, deterministic defence against an invented property
 * (systems/s1-maintenance/context/rules.md §2.2).
 */
export function validateExtraction(raw: unknown, sourceText: string): ValidationResult {
  const parsed = ExtractionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  }
  const value = enforceGroundedReferences(parsed.data, sourceText);
  return { ok: true, value };
}

export function enforceGroundedReferences(
  value: MaintenanceExtraction,
  sourceText: string,
): MaintenanceExtraction {
  const source = normalizeAddress(sourceText);
  const grounded = (candidate: string | null): boolean =>
    candidate === null ? true : source.includes(normalizeAddress(candidate));

  const propertyReference = grounded(value.property_reference) ? value.property_reference : null;
  const unitReference = grounded(value.unit_reference) ? value.unit_reference : null;

  const dropped: string[] = [];
  if (value.property_reference !== null && propertyReference === null) dropped.push('property_reference');
  if (value.unit_reference !== null && unitReference === null) dropped.push('unit_reference');

  return {
    ...value,
    property_reference: propertyReference,
    unit_reference: unitReference,
    missing_fields: dropped.length === 0 ? value.missing_fields : [...new Set([...value.missing_fields, ...dropped])],
  };
}

/** Required-field computation is the validator's job, never the model's. */
export function computeMissingFields(value: MaintenanceExtraction): string[] {
  const missing: string[] = [];
  if (!value.property_reference) missing.push('property_reference');
  if (!value.unit_reference) missing.push('unit_reference');
  if (value.issue_category === 'other' && collapseWhitespace(value.description_normalized).length < 20) {
    missing.push('issue_category');
  }
  return missing;
}

export function applyMissingFields(value: MaintenanceExtraction): MaintenanceExtraction {
  return { ...value, missing_fields: computeMissingFields(value) };
}

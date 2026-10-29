import { collapseWhitespace } from '../../../shared/text.ts';
import type { MaintenanceExtraction } from './extraction-schema.ts';
import type { DuplicateCandidate } from './duplicate.ts';
import type { PropertyMatchResult } from './property-match.ts';

export type GateDecision =
  | { kind: 'auto' }
  | { kind: 'needs_info'; missing: string[] }
  | { kind: 'hitl'; reason: 'low_confidence' | 'possible_duplicate' | 'rule_conflict' };

export type GateThresholds = { category: number; property: number };

/**
 * design §6, row by row. Deterministic: same inputs, same decision, with the
 * reason available for the exception queue.
 */
export function triage(input: {
  extraction: MaintenanceExtraction;
  property: PropertyMatchResult;
  duplicates: DuplicateCandidate[];
  thresholds: GateThresholds;
}): GateDecision {
  const { extraction, property, duplicates, thresholds } = input;
  const missing = extraction.missing_fields;

  if (property.conflict) return { kind: 'hitl', reason: 'rule_conflict' };

  if (property.propertyId === null) {
    const bestScore = property.candidates[0]?.score ?? 0;
    if (bestScore >= 0.5) return { kind: 'hitl', reason: 'low_confidence' };
    return { kind: 'needs_info', missing: missing.length > 0 ? missing : ['property_reference'] };
  }

  if (missing.length > 0) return { kind: 'needs_info', missing };

  const categoryConfidence = extraction.confidence.issue_category ?? 0;
  if (categoryConfidence < thresholds.category) return { kind: 'hitl', reason: 'low_confidence' };

  const propertyConfidence = Math.min(property.score, extraction.confidence.property_reference ?? 1);
  if (propertyConfidence < thresholds.property) return { kind: 'hitl', reason: 'low_confidence' };

  if (collapseWhitespace(extraction.description_normalized).length < 10) {
    return { kind: 'needs_info', missing: ['description_normalized'] };
  }

  if (duplicates.length > 0) return { kind: 'hitl', reason: 'possible_duplicate' };

  return { kind: 'auto' };
}

export function requiredQuestions(missing: string[]): string[] {
  return missing.map((field) => {
    switch (field) {
      case 'property_reference':
        return 'Which property or building is this about (name or address)?';
      case 'unit_reference':
        return 'Which unit or floor is affected?';
      case 'issue_category':
        return 'What exactly is the problem (for example: leaking pipe, no power, broken heater)?';
      case 'description_normalized':
        return 'Could you describe the problem in a little more detail?';
      default:
        return `Please provide: ${field.replace(/_/g, ' ')}.`;
    }
  });
}

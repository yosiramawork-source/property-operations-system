import assert from 'node:assert/strict';
import { test } from 'node:test';
import { triage } from '../triage.ts';
import type { MaintenanceExtraction } from '../extraction-schema.ts';
import type { PropertyMatchResult } from '../property-match.ts';

const thresholds = { category: 0.7, property: 0.85 };

function extraction(overrides: Partial<MaintenanceExtraction> = {}): MaintenanceExtraction {
  return {
    property_reference: 'Harbour View Apartments',
    unit_reference: '4B',
    issue_category: 'plumbing',
    description_normalized: 'Kitchen tap leaking under the sink',
    urgency: 'routine',
    access_notes: null,
    reporter: { name: null, contact: null, relation: 'unknown' },
    media_refs: [],
    missing_fields: [],
    confidence: { issue_category: 0.9, property_reference: 0.9 },
    ...overrides,
  };
}

function match(overrides: Partial<PropertyMatchResult> = {}): PropertyMatchResult {
  return {
    propertyId: 'p1',
    score: 0.98,
    method: 'label_exact',
    candidates: [{ propertyId: 'p1', score: 0.98, method: 'label_exact' }],
    conflict: false,
    ...overrides,
  };
}

test('triage: clean request proceeds automatically', () => {
  assert.deepEqual(triage({ extraction: extraction(), property: match(), duplicates: [], thresholds }), {
    kind: 'auto',
  });
});

test('triage: no property match asks the reporter for information', () => {
  const decision = triage({
    extraction: extraction({ property_reference: null, missing_fields: ['property_reference'] }),
    property: match({ propertyId: null, score: 0, method: null, candidates: [] }),
    duplicates: [],
    thresholds,
  });
  assert.equal(decision.kind, 'needs_info');
});

test('triage: a weak but plausible match goes to a human', () => {
  const decision = triage({
    extraction: extraction(),
    property: match({
      propertyId: null,
      score: 0.72,
      method: null,
      candidates: [{ propertyId: 'p1', score: 0.72, method: 'fuzzy' }],
    }),
    duplicates: [],
    thresholds,
  });
  assert.deepEqual(decision, { kind: 'hitl', reason: 'low_confidence' });
});

test('triage: a property conflict goes to a human', () => {
  const decision = triage({
    extraction: extraction(),
    property: match({ propertyId: null, conflict: true }),
    duplicates: [],
    thresholds,
  });
  assert.deepEqual(decision, { kind: 'hitl', reason: 'rule_conflict' });
});

test('triage: low category confidence goes to a human', () => {
  const decision = triage({
    extraction: extraction({ confidence: { issue_category: 0.69, property_reference: 0.95 } }),
    property: match(),
    duplicates: [],
    thresholds,
  });
  assert.deepEqual(decision, { kind: 'hitl', reason: 'low_confidence' });
});

test('triage: duplicate candidates go to a human, never merged automatically', () => {
  const decision = triage({
    extraction: extraction(),
    property: match(),
    duplicates: [{ requestId: 'r_prev', score: 0.81 }],
    thresholds,
  });
  assert.deepEqual(decision, { kind: 'hitl', reason: 'possible_duplicate' });
});

test('triage: emergency still proceeds automatically', () => {
  const decision = triage({
    extraction: extraction({ urgency: 'emergency' }),
    property: match(),
    duplicates: [],
    thresholds,
  });
  assert.equal(decision.kind, 'auto');
});

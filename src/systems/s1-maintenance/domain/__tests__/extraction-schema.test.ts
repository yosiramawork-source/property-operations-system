import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyMissingFields,
  computeMissingFields,
  enforceGroundedReferences,
  validateExtraction,
  type MaintenanceExtraction,
} from '../extraction-schema.ts';

const valid: MaintenanceExtraction = {
  property_reference: 'Harbour View Apartments',
  unit_reference: '4B',
  issue_category: 'plumbing',
  description_normalized: 'Kitchen tap has been dripping since yesterday',
  urgency: 'routine',
  access_notes: null,
  reporter: { name: 'Sari', contact: 'sari@example.com', relation: 'tenant' },
  media_refs: [],
  missing_fields: [],
  confidence: { issue_category: 0.92, property_reference: 0.96 },
};

const source = 'Hi, the kitchen tap in unit 4B at Harbour View Apartments has been dripping since yesterday.';

test('extraction: valid object passes', () => {
  const result = validateExtraction(valid, source);
  assert.equal(result.ok, true);
});

test('extraction: an invented property reference is discarded', () => {
  const result = validateExtraction({ ...valid, property_reference: 'Sunset Towers' }, source);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.property_reference, null);
    assert.ok(result.value.missing_fields.includes('property_reference'));
  }
});

test('extraction: an invented unit is discarded', () => {
  const result = validateExtraction({ ...valid, unit_reference: '99Z' }, source);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.unit_reference, null);
});

test('extraction: missing required fields make the schema fail', () => {
  const { issue_category: _ignored, ...withoutCategory } = valid;
  const result = validateExtraction(withoutCategory, source);
  assert.equal(result.ok, false);
});

test('extraction: unknown category is rejected, not coerced', () => {
  const result = validateExtraction({ ...valid, issue_category: 'roofing' } as unknown, source);
  assert.equal(result.ok, false);
});

test('extraction: missing fields are computed by the validator', () => {
  const value: MaintenanceExtraction = { ...valid, property_reference: null, unit_reference: null };
  const missing = computeMissingFields(value);
  assert.deepEqual(missing.sort(), ['property_reference', 'unit_reference']);
  assert.deepEqual(applyMissingFields(value).missing_fields.sort(), missing.sort());
});

test('extraction: a vague "other" category is reported as missing detail', () => {
  const value: MaintenanceExtraction = {
    ...valid,
    issue_category: 'other',
    description_normalized: 'problem',
  };
  assert.ok(computeMissingFields(value).includes('issue_category'));
});

test('extraction: grounding does not touch fields that are already null', () => {
  const value: MaintenanceExtraction = { ...valid, property_reference: null, unit_reference: null };
  const grounded = enforceGroundedReferences(value, source);
  assert.equal(grounded.property_reference, null);
  assert.deepEqual(grounded.missing_fields, []);
});

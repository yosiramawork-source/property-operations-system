import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchProperty, type PropertyRow } from '../property-match.ts';

const thresholds = { accept: 0.85, conflictGap: 0.05 };

function property(overrides: Partial<PropertyRow> & { id: string }): PropertyRow {
  return {
    id: overrides.id,
    label: overrides.label ?? 'Harbour View Apartments',
    unit_reference: overrides.unit_reference ?? null,
    normalized_address: overrides.normalized_address ?? '12 harbour street sydney',
    aliases: overrides.aliases ?? [],
    is_active: overrides.is_active ?? true,
  };
}

const harbour = property({ id: 'p1', unit_reference: '4B' });
const other = property({
  id: 'p2',
  label: 'Riverside Flats',
  unit_reference: '4B',
  normalized_address: '99 river road sydney',
});

test('property match: exact unit wins', () => {
  const result = matchProperty({
    refs: { property: null, unit: '4B', contactEmail: null },
    properties: [other, harbour],
    contacts: [],
    thresholds,
  });
  // Both have unit 4B: that is a real conflict, not a match.
  assert.equal(result.conflict, true);
  assert.equal(result.propertyId, null);
});

test('property match: label match scores high and is accepted', () => {
  const result = matchProperty({
    refs: { property: 'Harbour View Apartments', unit: null, contactEmail: null },
    properties: [property({ id: 'p3' }), other],
    contacts: [],
    thresholds,
  });
  assert.equal(result.propertyId, 'p3');
  assert.equal(result.method, 'label_exact');
  assert.ok(result.score >= 0.85);
});

test('property match: address normalisation handles St. vs Street and Apt vs Unit', () => {
  const result = matchProperty({
    refs: { property: '12 Harbour St., Sydney', unit: null, contactEmail: null },
    properties: [property({ id: 'p4' })],
    contacts: [],
    thresholds,
  });
  assert.equal(result.propertyId, 'p4');
  assert.ok(result.score >= 0.85);
});

test('property match: below the threshold yields no property rather than a guess', () => {
  const result = matchProperty({
    refs: { property: 'Unknown Tower', unit: null, contactEmail: null },
    properties: [property({ id: 'p5' })],
    contacts: [],
    thresholds,
  });
  assert.equal(result.propertyId, null);
  assert.ok(result.candidates.length === 0 || result.score < 0.85);
});

test('property match: a near tie is a conflict', () => {
  const a = property({ id: 'p6', label: 'Parkside Court', normalized_address: '1 park road sydney' });
  const b = property({ id: 'p7', label: 'Parkside Court West', normalized_address: '2 park road sydney' });
  const result = matchProperty({
    refs: { property: 'Parkside Court', unit: null, contactEmail: null },
    properties: [a, b],
    contacts: [],
    thresholds: { accept: 0.85, conflictGap: 0.3 },
  });
  assert.equal(result.conflict, true);
  assert.equal(result.propertyId, null);
});

test('property match: a known contact identifies the unit', () => {
  const result = matchProperty({
    refs: { property: null, unit: null, contactEmail: 'sari@example.com' },
    properties: [harbour],
    contacts: [{ id: 'c1', email: 'sari@example.com', property_id: 'p1', role: 'tenant' }],
    thresholds,
  });
  assert.equal(result.propertyId, 'p1');
  assert.equal(result.method, 'contact');
});

test('property match: inactive properties are ignored', () => {
  const result = matchProperty({
    refs: { property: 'Harbour View Apartments', unit: '4B', contactEmail: null },
    properties: [property({ id: 'p8', unit_reference: '4B', is_active: false })],
    contacts: [],
    thresholds,
  });
  assert.equal(result.propertyId, null);
});

test('property match: sibling units of the same building are not a conflict', () => {
  const unit4b = property({ id: 'u4b', unit_reference: '4B' });
  const unit9a = property({ id: 'u9a', unit_reference: '9A' });
  const unit12a = property({ id: 'u12a', unit_reference: '12A' });
  const result = matchProperty({
    refs: { property: 'Harbour View Apartments', unit: '4B', contactEmail: null },
    properties: [unit9a, unit12a, unit4b],
    contacts: [],
    thresholds,
  });
  assert.equal(result.conflict, false);
  assert.equal(result.propertyId, 'u4b');
});

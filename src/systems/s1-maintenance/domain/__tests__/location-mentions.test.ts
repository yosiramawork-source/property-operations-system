import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeAddress } from '../../../../shared/text.ts';
import { findLocationMentions } from '../location-mentions.ts';
import type { PropertyRow } from '../property-match.ts';

function property(id: string, label: string, unit: string | null, address: string, aliases: string[] = []): PropertyRow {
  return { id, label, unit_reference: unit, normalized_address: normalizeAddress(address), aliases, is_active: true };
}

// Same master as scripts/seed-dev.ts.
const master: PropertyRow[] = [
  property('p1', 'Harbour View Apartments', '4B', '12 Harbour Street, Sydney'),
  property('p2', 'Harbour View Apartments', '9A', '12 Harbour Street, Sydney'),
  property('p3', 'Harbour View Apartments', '12A', '12 Harbour Street, Sydney'),
  property('p4', 'Riverside Flats', '1A', '99 River Road, Sydney'),
  property('p5', 'Riverside Flats', '5', '99 River Road, Sydney'),
  property('p6', 'Riverside Flats', '7', '99 River Road, Sydney'),
];

test('locations: two buildings in one message are multiple (golden case two-properties)', () => {
  const result = findLocationMentions(
    'Both units affected\nThe hot water is out in unit 4B Harbour View Apartments and also in unit 5 Riverside Flats.',
    master,
  );
  assert.deepEqual(result.buildings, ['Harbour View Apartments', 'Riverside Flats']);
  assert.deepEqual(result.units, ['4B', '5']);
  assert.equal(result.multiple, true);
});

test('locations: two units in the same building are multiple', () => {
  const result = findLocationMentions('Water leaking from unit 4B into apt 9A at Harbour View Apartments.', master);
  assert.deepEqual(result.buildings, ['Harbour View Apartments']);
  assert.deepEqual(result.units, ['4B', '9A']);
  assert.equal(result.multiple, true);
});

test('locations: one building and one unit, named twice, is a single location', () => {
  const result = findLocationMentions(
    'Leaking tap in unit 4B\nHi, the kitchen tap in unit 4B at Harbour View Apartments has been dripping. 4B is on the second floor.',
    master,
  );
  assert.deepEqual(result.units, ['4B']);
  assert.equal(result.multiple, false);
});

test('locations: plain numbers and error codes are not units', () => {
  const result = findLocationMentions(
    'The water heater in unit 12A Harbour View Apartments shows error code E4 for 5 days, since 7am.',
    master,
  );
  assert.deepEqual(result.units, ['12A']);
  assert.equal(result.multiple, false);
});

test('locations: a marker word without a number is not a unit', () => {
  const result = findLocationMentions('Bocor di kamar mandi unit 4B Harbour View Apartments, flat roof above is wet.', master);
  assert.deepEqual(result.units, ['4B']);
  assert.equal(result.multiple, false);
});

test('locations: a label inside a longer label is one building, not two', () => {
  const nested = [
    property('h1', 'Harbour View', null, '1 Bay Road, Sydney'),
    property('h2', 'Harbour View Apartments', '4B', '12 Harbour Street, Sydney'),
  ];
  const result = findLocationMentions('Problem in unit 4B Harbour View Apartments.', nested);
  assert.deepEqual(result.buildings, ['Harbour View Apartments']);
  assert.equal(result.multiple, false);
});

test('locations: an alias and the label of the same building count once', () => {
  const withAlias = [property('a1', 'Harbour View Apartments', '4B', '12 Harbour Street, Sydney', ['HVA'])];
  const result = findLocationMentions('HVA unit 4B: tap dripping. (Harbour View Apartments)', withAlias);
  assert.deepEqual(result.buildings, ['Harbour View Apartments']);
  assert.equal(result.multiple, false);
});

test('locations: the street address counts as its building', () => {
  const result = findLocationMentions('Lights out at 12 Harbour Street Sydney and at Riverside Flats.', master);
  assert.deepEqual(result.buildings, ['Harbour View Apartments', 'Riverside Flats']);
  assert.equal(result.multiple, true);
});

test('locations: a message that names nothing is not multiple', () => {
  const result = findLocationMentions('There is a problem in the flat, please send someone.', master);
  assert.deepEqual(result, { buildings: [], units: [], multiple: false });
});

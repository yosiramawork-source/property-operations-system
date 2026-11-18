import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeAddress } from '../../shared/text.ts';
import { DUPLICATE_THRESHOLD, descriptionSimilarity } from '../../systems/s1-maintenance/domain/duplicate.ts';
import { findLocationMentions } from '../../systems/s1-maintenance/domain/location-mentions.ts';
import type { PropertyRow } from '../../systems/s1-maintenance/domain/property-match.ts';
import { decideUrgency } from '../../systems/s1-maintenance/domain/urgency.ts';
import { generateScenarios, misspell, type Building, type Scenario } from '../tenant-scenarios.ts';

const buildings: Building[] = [
  { label: 'Harbour View Apartments', units: ['4B', '9A', '12A'] },
  { label: 'Riverside Flats', units: ['1A', '5', '7'] },
];
const master: PropertyRow[] = buildings.flatMap((b, i) =>
  b.units.map((unit, j) => ({
    id: `p${i}${j}`,
    label: b.label,
    unit_reference: unit,
    normalized_address: normalizeAddress(`${i + 1} Test Street`),
    aliases: [],
    is_active: true,
  })),
);
const batch = generateScenarios({ seed: 20261116, count: 400, buildings });
const of = (kind: Scenario['kind']): Scenario[] => batch.filter((s) => s.kind === kind);
const source = (s: Scenario): string => `${s.subject}\n${s.text}`;

test('scenarios: the same seed gives the same emails, another seed does not', () => {
  assert.deepEqual(generateScenarios({ seed: 1, count: 30, buildings }), generateScenarios({ seed: 1, count: 30, buildings }));
  assert.notDeepEqual(generateScenarios({ seed: 1, count: 30, buildings }), generateScenarios({ seed: 2, count: 30, buildings }));
  assert.equal(batch.length, 400);
});

test('scenarios: every kind and both languages appear in a large batch', () => {
  for (const kind of ['routine', 'urgent', 'emergency', 'typo_building', 'wrong_unit', 'vague', 'common_area', 'two_locations', 'duplicate'] as const) {
    assert.ok(of(kind).length > 0, kind);
  }
  assert.ok(batch.some((s) => s.language === 'id'));
  assert.ok(batch.some((s) => s.language === 'en'));
});

test('scenarios: a located email names exactly its building and unit, as the system will read them', () => {
  for (const s of [...of('routine'), ...of('urgent'), ...of('emergency')]) {
    const found = findLocationMentions(source(s), master);
    assert.deepEqual(found.buildings, [s.building], s.text);
    assert.deepEqual(found.units, [s.unit!.toUpperCase()], s.text);
    assert.equal(found.multiple, false, s.text);
  }
});

test('scenarios: two-location emails are caught by the deterministic check; vague ones name nothing', () => {
  for (const s of of('two_locations')) assert.equal(findLocationMentions(source(s), master).multiple, true, s.text);
  for (const s of of('vague')) assert.deepEqual(findLocationMentions(source(s), master), { buildings: [], units: [], multiple: false });
});

test('scenarios: emergencies trip the keyword rules even if the model says routine', () => {
  for (const s of of('emergency')) {
    const decision = decideUrgency({ text: source(s), modelUrgency: 'routine', category: s.expect.category ?? 'other' });
    assert.equal(decision.urgency, 'emergency', s.text);
  }
});

test('scenarios: non-emergency emails avoid emergency keywords, except the deliberate "asap" ones', () => {
  for (const s of [...of('routine'), ...of('urgent'), ...of('typo_building'), ...of('wrong_unit'), ...of('vague'), ...of('common_area')]) {
    const decision = decideUrgency({ text: source(s), modelUrgency: 'routine', category: 'other' });
    if (s.expect.note?.includes('asap')) assert.equal(decision.urgency, 'emergency', s.text);
    else assert.notEqual(decision.urgency, 'emergency', s.text);
  }
});

test('scenarios: a misspelt building is never the exact label; a wrong unit never exists', () => {
  for (const label of buildings.map((b) => b.label)) {
    for (const pick of [0, 0.3, 0.6, 0.99]) assert.notEqual(misspell(label, pick), label);
  }
  const units = new Set(buildings.flatMap((b) => b.units));
  for (const s of of('wrong_unit')) {
    const found = findLocationMentions(source(s), master);
    for (const unit of found.units) assert.ok(!units.has(unit), s.text);
  }
});

test('scenarios: a duplicate repeats an earlier request closely enough for duplicate detection', () => {
  for (const dup of of('duplicate')) {
    const original = batch.find((s) => s !== dup && s.kind !== 'duplicate' && dup.text.endsWith(s.text));
    assert.ok(original, dup.text);
    const score = descriptionSimilarity(dup.text, original.text);
    assert.ok(score >= DUPLICATE_THRESHOLD, `${score} ${dup.text}`);
  }
});

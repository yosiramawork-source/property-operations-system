import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeCase } from '../leasing-golden.ts';
import { generateLeasingScenarios } from '../leasing-scenarios.ts';

const listings = [
  { code: 'HV-4B', label: 'Harbour View Apartments', unit: '4B' },
  { code: 'HV-9A', label: 'Harbour View Apartments', unit: '9A' },
  { code: 'RF-1A', label: 'Riverside Flats', unit: '1A' },
  { code: 'RF-5', label: 'Riverside Flats', unit: '5' },
];
const unlisted = [{ label: 'Riverside Flats', unit: '7' }, { label: 'Harbour View Apartments', unit: '12A' }];

test('leasing scenarios: a seed replays the wave; every scenario has an expectation; portal prospects are new each wave', () => {
  const input = { seed: 42, count: 30, listings, unlisted, firstProspect: 12, portal: true };
  const first = generateLeasingScenarios(input);
  assert.deepEqual(generateLeasingScenarios(input), first);
  assert.equal(first.length, 30);
  assert.ok(new Set(first.map((s) => s.kind)).size >= 8, 'the wave mixes kinds');
  const prospects = first.map((s) => s.prospect).filter((p): p is string => p !== null);
  assert.equal(new Set(prospects).size, prospects.length, 'each portal prospect is a new person');
  assert.ok(prospects.every((p) => Number(p.slice(1)) > 12));
  assert.ok(first.every((s) => s.channel === 'direct' ? s.prospect === null : true), 'direct emails have one identity (Task 0 outcome B)');
  assert.ok(first.filter((s) => s.channel === 'direct' && s.expect.status === 'attached').every((s) => s.expect.reply === 'skipped_or_any'));
});

test('leasing scenarios: without a portal account only direct kinds are made', () => {
  const wave = generateLeasingScenarios({ seed: 7, count: 12, listings, unlisted, firstProspect: 0, portal: false });
  assert.ok(wave.every((s) => s.channel === 'direct'));
});

test('leasing scenarios: what the generator expects is what the checks decide for a perfect copy', () => {
  // The generator's expectations agree with S3's own checks, given the facts a careful model would copy.
  const wave = generateLeasingScenarios({ seed: 2026, count: 30, listings, unlisted, firstProspect: 0, portal: true });
  for (const scenario of wave.filter((s) => ['portal_code', 'portal_name_unit', 'portal_multiple', 'portal_typo', 'portal_address_only', 'equal_treatment'].includes(s.kind))) {
    const codes = scenario.body.match(/\b[A-Z]{2,4}-[A-Z0-9]{1,5}\b/g) ?? [];
    const outcome = judgeCase(
      { id: scenario.kind, tags: [], channel: 'portal', reply_to: ['someone+p001@example.com'], subject: scenario.subject, body: scenario.body, extraction: { inquiry_kind: 'rental_inquiry', listing_codes_as_written: codes }, expected: { inquiry_kind: 'rental_inquiry', gate: 'lead', reply: 'reply_to' } },
      { inquiry_kind: 'rental_inquiry', listing_codes_as_written: codes, property_reference_as_written: null, unit_reference_as_written: null, contact_name_as_written: null, contact_phone_as_written: null, contact_email_as_written: null, move_in_as_written: null, viewing_preference_as_written: null, confidence: { inquiry_kind: 0.95 } },
    );
    assert.equal(outcome.template, scenario.expect.reply, `${scenario.kind}: ${scenario.body}`);
    if (scenario.expect.listingCode) assert.equal(outcome.listing_code, scenario.expect.listingCode, scenario.kind);
  }
});

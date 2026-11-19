import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderInvoice } from '../invoice-render.ts';
import { generateVendorScenarios } from '../vendor-scenarios.ts';

const vendors = [
  { name: 'Budi Plumbing Services', aliases: ['Budi Plumbing'] },
  { name: 'Spark Electrical Pty Ltd', aliases: ['Spark Electrical'] },
];
const completed = Array.from({ length: 40 }, (_, i) => ({ reference: `MR-2026-${String(i + 1).padStart(4, '0')}`, assignee: i % 2 ? 'Spark Electrical' : 'Budi Plumbing', completed: true }));
const open = [{ reference: 'MR-2026-0900', assignee: 'Budi Plumbing', completed: false }];

test('vendor scenarios: a seed replays the same wave; every kind has an expectation; work orders are not reused', () => {
  const input = { seed: 42, count: 30, vendors, completed, open, today: new Date('2026-11-19T00:00:00Z') };
  const first = generateVendorScenarios(input);
  const again = generateVendorScenarios(input);
  assert.deepEqual(first, again);
  assert.equal(first.length, 30);
  assert.ok(new Set(first.map((s) => s.kind)).size >= 6, 'the wave mixes kinds');
  const fresh = first.filter((s) => s.kind !== 'resend_same_pdf' && s.kind !== 'retyped_copy' && s.reference !== null);
  assert.equal(new Set(fresh.map((s) => s.reference)).size, fresh.length, 'one invoice per work order, except resends and copies');
  for (const scenario of first) {
    assert.ok(['matched', 'duplicate', 'needs_review'].includes(scenario.expect.status));
    if (scenario.spec) assert.ok(renderInvoice(scenario.spec).text.includes(scenario.spec.number!));
    if (scenario.resendOf !== undefined) assert.ok(scenario.resendOf < first.indexOf(scenario));
  }
});

test('vendor scenarios: with no completed work order nothing pretends to match', () => {
  const scenarios = generateVendorScenarios({ seed: 7, count: 10, vendors, completed: [], open: [], today: new Date('2026-11-19T00:00:00Z') });
  assert.ok(scenarios.every((s) => s.expect.status !== 'matched'));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_LLM_PRICING, estimateCostUsd } from '../types.ts';

test('llm cost: the default is the small-model list price', () => {
  assert.deepEqual(DEFAULT_LLM_PRICING, { inputUsdPerMTok: 0.15, outputUsdPerMTok: 0.6 });
  assert.equal(estimateCostUsd(1_000_000, 1_000_000), 0.75);
});

test('llm cost: configured pricing is what the ledger and the budget see', () => {
  const larger = { inputUsdPerMTok: 2.5, outputUsdPerMTok: 10 };
  assert.equal(estimateCostUsd(1_000_000, 1_000_000, larger), 12.5);
  // Same call, sixteen times the cost: with the default price the budget would never trip.
  assert.ok(estimateCostUsd(1200, 300, larger) > 16 * estimateCostUsd(1200, 300));
});

test('llm cost: zero tokens cost nothing', () => {
  assert.equal(estimateCostUsd(0, 0), 0);
});

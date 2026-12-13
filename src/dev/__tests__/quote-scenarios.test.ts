import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gate, preChecks } from '../../systems/s4-procurement/domain/checks.ts';
import { judgeQuoteCase, perfectCopy } from '../procurement-golden.ts';
import { QUOTE_SCENARIO_KINDS, asGoldenCase, generateQuoteScenarios, scenarioOf, written } from '../quote-scenarios.ts';

test('quote scenarios: a seed replays the wave; the wave mixes kinds; ids follow on', () => {
  const first = generateQuoteScenarios({ seed: 42, count: 40, firstId: 8 });
  assert.deepEqual(generateQuoteScenarios({ seed: 42, count: 40, firstId: 8 }), first);
  assert.equal(first.length, 40);
  assert.ok(new Set(first.map((s) => s.kind)).size >= 10, 'the wave mixes kinds');
  assert.equal(first[0]!.id, 'q008');
  assert.ok(first.filter((s) => s.expected.status === 'recorded').length >= first.length / 3, 'enough firm quotes to reach purchase orders');
  assert.deepEqual(new Set(generateQuoteScenarios({ seed: 1, count: 10, kinds: ['decline'] }).map((s) => s.kind)), new Set(['decline']));
});

test('written amounts use the tenant format: 1,250.50', () => {
  assert.equal(written(125_050), '1,250.50');
  assert.equal(written(45_000), '450.00');
  assert.equal(written(18_007), '180.07');
});

test('every expectation is what S4 itself decides for a perfect copy, for every kind and many amounts', () => {
  const amounts = [18_000, 45_000, 52_013, 94_099, 120_000];
  for (const kind of QUOTE_SCENARIO_KINDS) {
    for (const amount of amounts) {
      const scenario = scenarioOf(kind, `t-${kind}-${amount}`, amount, 'Budi', 'clear the blocked drain');
      const golden = asGoldenCase(scenario);
      if (golden === null) {
        // A scan: the platform reader finds no text; S4 stops before the model.
        const pre = preChecks({
          identification: { result: 'known', invitation: { id: 'inv', code: 'RFQ-2026-0007-A', vendorEmail: 'vendor@example.com', rfqStatus: 'open' }, source: 'thread' },
          subject: 'Re: [RFQ-2026-0007-A] Request for quote',
          body: scenario.body,
          documents: [{ filename: scenario.pdf!.filename, textStatus: 'no_text', text: null }],
          otherAttachments: [],
        });
        const decision = gate(pre.results);
        assert.equal(decision.decision === 'record' ? 'record' : `review:${[...decision.reasons].sort().join('+')}`, scenario.expected.gate, kind);
        continue;
      }
      const outcome = judgeQuoteCase(golden, perfectCopy(golden));
      assert.equal(outcome.gate, scenario.expected.gate, `${kind} at ${amount}: ${JSON.stringify(outcome)}`);
      if (outcome.recorded) assert.equal(outcome.total_minor, scenario.expected.totalMinor, `${kind} at ${amount}: the recorded price`);
    }
  }
});

test('a generated wave holds no wrong price: whatever would be recorded is the price the email firmly offers', () => {
  for (const scenario of generateQuoteScenarios({ seed: 7, count: 200 })) {
    const golden = asGoldenCase(scenario);
    if (!golden) continue;
    const outcome = judgeQuoteCase(golden, perfectCopy(golden));
    if (outcome.recorded) assert.equal(outcome.total_minor, scenario.expected.totalMinor, scenario.id);
    assert.equal(outcome.gate, scenario.expected.gate, `${scenario.id} ${scenario.kind}`);
  }
});

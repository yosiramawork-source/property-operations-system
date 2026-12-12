import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeCase, loadGoldenDataset, perfectCopy, summarize } from '../leasing-golden.ts';

test('S3 golden dataset: at least 20 cases and 4 equal-treatment pairs, covering every kind of design §15', () => {
  const dataset = loadGoldenDataset();
  assert.ok(dataset.cases.length >= 20);
  const pairs = new Set(dataset.cases.map((c) => c.pair).filter(Boolean));
  assert.ok(pairs.size >= 4, `${pairs.size} pairs`);
  const tags = new Set(dataset.cases.flatMap((c) => c.tags));
  for (const tag of ['direct', 'portal', 'listing_code', 'name_unit', 'address_only', 'not_listed', 'multiple', 'maintenance', 'other', 'prompt_injection', 'indonesian', 'thread', 'equal_treatment']) {
    assert.ok(tags.has(tag), `missing ${tag}`);
  }
});

test('S3 golden dataset offline: a perfect copy agrees with every expectation, sends no wrong fact, and treats pairs the same', () => {
  const dataset = loadGoldenDataset();
  const outcomes = dataset.cases.map((c) => judgeCase(c, perfectCopy(c)));
  const summary = summarize(dataset.cases, outcomes);
  assert.deepEqual(summary.misses, []);
  assert.equal(summary.wrong_fact_replies, 0);
  assert.deepEqual(summary.pairs_differing, []);
  assert.equal(summary.kind_accuracy, 1);
});

test('S3 golden dataset: a model that invents a unit, or treats a pair differently, is caught', () => {
  const dataset = loadGoldenDataset();
  const outcomes = dataset.cases.map((c) => {
    const copy = perfectCopy(c);
    // A bad model: invents HV-4B everywhere, and calls the "children" variant "other".
    const bad = { ...copy, listing_codes_as_written: ['HV-4B'], ...(c.id === 'pair1-children' ? { inquiry_kind: 'other' } : {}) };
    return judgeCase(c, bad);
  });
  const summary = summarize(dataset.cases, outcomes);
  assert.equal(summary.wrong_fact_replies, 0, 'an invented code that is not in the email never becomes a fact');
  assert.deepEqual(summary.pairs_differing, ['children']);
});

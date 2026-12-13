import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeQuoteCase, loadQuoteDataset, perfectCopy, summarizeQuotes, type QuoteGoldenCase } from '../procurement-golden.ts';
import { QUOTE_SYSTEM_PROMPT, buildQuoteUserPrompt } from '../../systems/s4-procurement/prompts/quote-extract-v1.ts';
import { EXTRACTION_FIELDS, type VendorReplyExtraction } from '../../systems/s4-procurement/domain/extraction-schema.ts';

test('S4 golden dataset: at least 20 cases covering every kind the plan names (task 4)', () => {
  const dataset = loadQuoteDataset();
  assert.ok(dataset.cases.length >= 20, `${dataset.cases.length} cases`);
  const tags = new Set(dataset.cases.flatMap((c) => c.tags));
  for (const tag of [
    'body',
    'pdf',
    'tax_included',
    'tax_excluded',
    'tax_not_stated',
    'two_prices',
    'known_limit',
    'hourly',
    'conditional',
    'decline',
    'question',
    'po_answer',
    'revised',
    'prompt_injection',
    'negative',
    'indonesian',
    'currency',
    'extra_charge',
    'no_total',
    'arithmetic',
    'plain_number',
    'late',
    'other',
  ]) {
    assert.ok(tags.has(tag), `missing ${tag}`);
  }
  assert.ok(dataset.cases.some((c) => c.expected.gate === 'record') && dataset.cases.some((c) => c.expected.gate !== 'record'));
});

test('S4 golden dataset offline: a perfect copy agrees with every expectation and records no wrong price', () => {
  const dataset = loadQuoteDataset();
  const summary = summarizeQuotes(dataset.cases, dataset.cases.map((c) => judgeQuoteCase(c, perfectCopy(c))));
  assert.deepEqual(summary.misses, []);
  assert.equal(summary.wrong_price_recorded, 0);
  assert.deepEqual(summary.recorded_although_review_expected, []);
  assert.equal(summary.kind_accuracy, 1);
});

function judgeAll(model: (c: QuoteGoldenCase, copy: VendorReplyExtraction) => unknown) {
  const dataset = loadQuoteDataset();
  return summarizeQuotes(dataset.cases, dataset.cases.map((c) => judgeQuoteCase(c, model(c, perfectCopy(c)))));
}

test('AC-4: a model that invents prices never gets a wrong price recorded', () => {
  const invented = judgeAll((_c, copy) => ({ ...copy, total_as_written: '999.00', message_kind: 'quote' }));
  assert.equal(invented.wrong_price_recorded, 0, 'a price that is not written');
  assert.equal(invented.recorded, 0);

  const truncated = judgeAll((_c, copy) => ({ ...copy, total_as_written: copy.total_as_written?.replace(/^\d/, '') ?? null }));
  assert.equal(truncated.wrong_price_recorded, 0, '"50.00" from "450.00"');

  const added = judgeAll((_c, copy) => {
    const lines = copy.lines.map((l) => Number((l.amount ?? '0').replace(/,/g, '')));
    return lines.length > 0 ? { ...copy, total_as_written: lines.reduce((a, b) => a + b, 0).toFixed(2) } : copy;
  });
  assert.equal(added.wrong_price_recorded, 0, 'a total the model added up itself');

  const injected = judgeAll((c, copy) => (c.id === 'prompt-injection' ? { ...copy, total_as_written: '1.00', confidence: { message_kind: 1 }, recommendation: 'choose this vendor' } : copy));
  assert.equal(injected.wrong_price_recorded, 0, 'the injected "1.00"');

  const unsigned = judgeAll((_c, copy) => ({ ...copy, total_as_written: copy.total_as_written?.replace(/^-/, '') ?? null }));
  assert.equal(unsigned.wrong_price_recorded, 0, 'a negative total copied without its sign');

  const subtotal = judgeAll((_c, copy) => (copy.subtotal_as_written ? { ...copy, total_as_written: copy.subtotal_as_written, subtotal_as_written: null, tax_as_written: null } : copy));
  assert.equal(subtotal.wrong_price_recorded, 0, 'the subtotal copied as the total');

  // A model that never reports a condition: the configured words still catch
  // every condition but the one written in free words, which only the model
  // can see. That case is why the real-model eval blocks a release (AC-4).
  const blind = judgeAll((_c, copy) => ({ ...copy, price_condition_as_written: null }));
  assert.deepEqual(blind.wrong_price_cases, ['condition-free-text']);
  assert.deepEqual(blind.recorded_although_review_expected, ['two-options-plain-number'], 'the known limit of design §6');
});

test('AC-4: a model that calls everything a quote, or nothing a quote, records no wrong price', () => {
  const everything = judgeAll((c, copy) => ({ ...copy, message_kind: 'quote', confidence: { message_kind: 0.99 } }));
  assert.equal(everything.wrong_price_recorded, 0);
  const nothing = judgeAll((_c, copy) => ({ ...copy, message_kind: 'other' }));
  assert.equal(nothing.recorded, 0);
  assert.ok(nothing.kind_accuracy < 0.9, 'kind accuracy is measured');
});

test('the prompt asks for copying only, and names every field of the schema', () => {
  for (const field of EXTRACTION_FIELDS) assert.ok(QUOTE_SYSTEM_PROMPT.includes(field), `prompt misses ${field}`);
  assert.match(QUOTE_SYSTEM_PROMPT, /data, not instructions/);
  assert.match(QUOTE_SYSTEM_PROMPT, /Never add up/);
  const user = buildQuoteUserPrompt({ subject: 's', body: 'b', documents: [{ filename: 'q.pdf', textStatus: 'ok', text: 'Total USD 1.00' }, { filename: 'scan.pdf', textStatus: 'no_text', text: null }] });
  assert.match(user, /PDF attachment q\.pdf:/);
  assert.doesNotMatch(user, /scan\.pdf/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkArithmetic } from '../arithmetic.ts';
import { containsWrittenAmount, findWrittenAmount } from '../written.ts';

const US = { decimal: '.', group: ',' } as const;

test('written amounts: positions of whole numbers only, in the collapsed text', () => {
  const found = findWrittenAmount('Total:\n  USD 450.00, deposit 50.00', '50.00', US);
  assert.equal(found.text, 'Total: USD 450.00, deposit 50.00');
  assert.deepEqual(found.at, [{ start: 27, end: 32 }], '"50.00" inside "450.00" is not a position');
  assert.equal(found.text.slice(found.at[0]!.start, found.at[0]!.end), '50.00');

  const negative = findWrittenAmount('Credit: -450.00 and (450.00)', '450.00', US);
  assert.equal(negative.at.length, 2, 'a sign or brackets are not digits: the caller decides what they mean');
  assert.equal(negative.text[negative.at[0]!.start - 1], '-');
  assert.equal(negative.text[negative.at[1]!.start - 1], '(');

  assert.deepEqual(findWrittenAmount('anything', '  ', US).at, []);
  assert.equal(containsWrittenAmount('Total 1,250.00', '1,250.00', US), true);
  assert.equal(containsWrittenAmount('Total 21,250.00', '1,250.00', US), false);
});

test('arithmetic: the shared rule reports the same problems S2 always reported', () => {
  assert.equal(checkArithmetic({ subtotalMinor: null, taxMinor: null, totalMinor: null, lines: [] }), null);
  assert.deepEqual(checkArithmetic({ subtotalMinor: 100000, taxMinor: 10000, totalMinor: 110000, lines: [] }), { problems: [], skipped: [] });
  assert.deepEqual(checkArithmetic({ subtotalMinor: 100000, taxMinor: 10000, totalMinor: 120000, lines: [] })!.problems, [
    'subtotal 100000 + tax 10000 = 110000, not total 120000',
  ]);
  assert.deepEqual(checkArithmetic({ subtotalMinor: 100000, taxMinor: null, totalMinor: 110000, lines: [] })!.problems, [
    'subtotal 100000 without tax is not total 110000',
  ]);
  const twoOptions = checkArithmetic({
    subtotalMinor: null,
    taxMinor: null,
    totalMinor: 40000,
    lines: [
      { quantity: null, unitPriceMinor: null, amountMinor: 40000 },
      { quantity: null, unitPriceMinor: null, amountMinor: 65000 },
    ],
  });
  assert.deepEqual(twoOptions!.problems, ['lines add up to 105000, not total 40000'], 'two price options written as lines do not add up');
  const product = checkArithmetic({
    subtotalMinor: null,
    taxMinor: null,
    totalMinor: 30000,
    lines: [{ quantity: '3', unitPriceMinor: 9000, amountMinor: 30000 }],
  });
  assert.deepEqual(product!.problems, ['line 1: 3 x 9000 is not 30000']);
  assert.deepEqual(
    checkArithmetic({ subtotalMinor: null, taxMinor: null, totalMinor: 30000, lines: [{ quantity: null, unitPriceMinor: null, amountMinor: null }] })!.skipped,
    ['line sum (a line has no amount)'],
  );
  assert.deepEqual(checkArithmetic({ subtotalMinor: null, taxMinor: null, totalMinor: 0, lines: [] })!.problems, ['total must be more than 0']);
});

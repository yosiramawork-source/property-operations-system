import assert from 'node:assert/strict';
import { test } from 'node:test';
import { similarity } from '../../../../shared/text.ts';
import { DUPLICATE_THRESHOLD, descriptionSimilarity } from '../duplicate.ts';

// The pair from the first load test (18 November 2026): the extraction kept the
// apology and the signature on the resend but not on the original.
const ORIGINAL = 'A crack appeared in the living room wall of unit 9A, Harbor View Apartments.';
const RESEND = 'Sorry, sending this again. A crack appeared in the living room wall of unit 9A, Harbor View Apartments. Thanks, Priya';

test('duplicate: a resend wrapped in an apology and a signature is a candidate', () => {
  assert.ok(similarity(RESEND, ORIGINAL) < DUPLICATE_THRESHOLD, 'plain similarity alone misses it');
  assert.ok(descriptionSimilarity(RESEND, ORIGINAL) >= DUPLICATE_THRESHOLD);
  assert.equal(descriptionSimilarity(RESEND, ORIGINAL), descriptionSimilarity(ORIGINAL, RESEND), 'order does not matter');
});

test('duplicate: the same holds for an Indonesian resend', () => {
  const original = 'Dinding ruang tamu unit 9A retak cukup panjang sejak kemarin.';
  const resend = 'Maaf, saya kirim lagi. Dinding ruang tamu unit 9A retak cukup panjang sejak kemarin. Terima kasih, Budi';
  assert.ok(descriptionSimilarity(resend, original) >= DUPLICATE_THRESHOLD);
});

test('duplicate: two different problems in the same unit stay apart', () => {
  const tap = 'The kitchen tap in unit 4B drips all night and the sink cabinet is wet.';
  const door = 'The bathroom door handle in unit 4B came off and the door will not close.';
  assert.ok(descriptionSimilarity(tap, door) < DUPLICATE_THRESHOLD);
});

test('duplicate: a very short description is not boosted by containment', () => {
  const short = 'No power.';
  const long = 'No power in the whole unit since this morning, the fridge is off too.';
  assert.equal(descriptionSimilarity(short, long), similarity(short, long));
  assert.ok(descriptionSimilarity(short, long) < DUPLICATE_THRESHOLD);
});

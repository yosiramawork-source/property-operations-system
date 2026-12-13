import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvCell } from '../csv-export.ts';
import { parseInvoiceDate } from '../../../../shared/dates.ts';
import { formatMinor, lineProductMatches, parseAmount, resolveCurrency } from '../../../../shared/money.ts';
import { normalizeVendorName } from '../../../../shared/vendor-name.ts';
import { containsWritten, containsWrittenAmount } from '../../../../shared/written.ts';
import { findMrReferences, normalizeInvoiceNumber } from '../normalize.ts';

const US = { decimal: '.', group: ',' } as const;
const EU = { decimal: ',', group: '.' } as const;

test('money: amounts as written become integer minor units, or are refused', () => {
  assert.deepEqual(parseAmount('1,250.00', US, 2), { ok: true, minor: 125000 });
  assert.deepEqual(parseAmount('$1,250.00', US, 2), { ok: true, minor: 125000 });
  assert.deepEqual(parseAmount('USD 1250', US, 2), { ok: true, minor: 125000 });
  assert.deepEqual(parseAmount('0.5', US, 2), { ok: true, minor: 50 });
  assert.deepEqual(parseAmount('12,345,678.90 AUD', US, 2), { ok: true, minor: 1234567890 });
  assert.deepEqual(parseAmount('1.250,00', EU, 2), { ok: true, minor: 125000 });
  assert.deepEqual(parseAmount('1,25', US, 2), { ok: false, reason: 'not_a_number' }, 'a European 1,25 must not become 125.00');
  assert.deepEqual(parseAmount('1.250,00', US, 2), { ok: false, reason: 'not_a_number' });
  assert.deepEqual(parseAmount('1.255', US, 2), { ok: false, reason: 'too_many_decimals' });
  assert.deepEqual(parseAmount('-45.00', US, 2), { ok: false, reason: 'negative' });
  assert.deepEqual(parseAmount('(45.00)', US, 2), { ok: false, reason: 'negative' });
  assert.deepEqual(parseAmount('45.00 CR', US, 2), { ok: false, reason: 'negative' });
  assert.deepEqual(parseAmount('forty', US, 2), { ok: false, reason: 'not_a_number' });
  assert.deepEqual(parseAmount('', US, 2), { ok: false, reason: 'empty' });
  assert.deepEqual(parseAmount('99999999999999999', US, 2), { ok: false, reason: 'too_large' });
  assert.deepEqual(parseAmount('1500', US, 0), { ok: true, minor: 1500 });
});

test('money: formatting and line products are exact', () => {
  assert.equal(formatMinor(125000, 2), '1250.00');
  assert.equal(formatMinor(5, 2), '0.05');
  assert.equal(formatMinor(1500, 0), '1500');
  assert.equal(lineProductMatches('2', 4500, 9000), true);
  assert.equal(lineProductMatches('1.5', 3333, 5000), true, 'rounding by one cent is accepted');
  assert.equal(lineProductMatches('1.5', 3333, 5002), false);
  assert.equal(lineProductMatches('two', 3333, 5000), null);
});

test('money: currency comes from the code, the symbol or the tenant, and nothing else', () => {
  assert.deepEqual(resolveCurrency('USD', 'USD'), { ok: true, currency: 'USD', assumed: false });
  assert.deepEqual(resolveCurrency('$', 'AUD'), { ok: true, currency: 'AUD', assumed: false });
  assert.deepEqual(resolveCurrency('US$', 'AUD'), { ok: true, currency: 'USD', assumed: false });
  assert.deepEqual(resolveCurrency(null, 'USD'), { ok: true, currency: 'USD', assumed: true });
  assert.deepEqual(resolveCurrency('€', 'USD'), { ok: true, currency: 'EUR', assumed: false });
  assert.deepEqual(resolveCurrency('$', 'EUR'), { ok: false, written: '$' });
  assert.deepEqual(resolveCurrency('bitcoins', 'USD'), { ok: false, written: 'bitcoins' });
});

test('dates: written dates are read by the tenant order, impossible ones are refused', () => {
  assert.equal(parseInvoiceDate('2026-11-18', 'MDY'), '2026-11-18');
  assert.equal(parseInvoiceDate('Nov 18, 2026', 'MDY'), '2026-11-18');
  assert.equal(parseInvoiceDate('18 November 2026', 'MDY'), '2026-11-18');
  assert.equal(parseInvoiceDate('18th Nov 2026', 'DMY'), '2026-11-18');
  assert.equal(parseInvoiceDate('11/18/2026', 'MDY'), '2026-11-18');
  assert.equal(parseInvoiceDate('18/11/2026', 'DMY'), '2026-11-18');
  assert.equal(parseInvoiceDate('18/11/2026', 'MDY'), null, 'month 18 does not exist');
  assert.equal(parseInvoiceDate('02/30/2026', 'MDY'), null);
  assert.equal(parseInvoiceDate('11/18/26', 'MDY'), null, 'two-digit years are refused');
  assert.equal(parseInvoiceDate('next Tuesday', 'MDY'), null);
});

test('names: vendor names and invoice numbers compare after normalisation, never fuzzily', () => {
  assert.equal(normalizeVendorName('Budi Plumbing Services Pty Ltd'), 'budi plumbing services');
  assert.equal(normalizeVendorName('PT. Budi & Sons'), 'budi and sons');
  assert.equal(normalizeVendorName('Café Repairs, Inc.'), 'cafe repairs');
  assert.notEqual(normalizeVendorName('Budi Plumbing'), normalizeVendorName('Budi Plumbing Services'));
  assert.equal(normalizeInvoiceNumber('inv - 001'), 'INV001');
  assert.equal(normalizeInvoiceNumber('INV#001'), 'INV001');
});

test('written amounts: only a whole number counts, never part of a longer one', () => {
  const has = (text: string, written: string, format: { decimal: '.' | ','; group: ',' | '.' | ' ' | "'" | '' } = US) =>
    containsWrittenAmount(text, written, format);

  // Leading digits cut off.
  assert.equal(has('Total: 450.00', '50.00'), false);
  assert.equal(has('Total 21,250.00', '1,250.00'), false);
  assert.equal(has('Total 1,250.00', '250.00'), false, 'a group separator with a digit before it continues the number');
  assert.equal(has('Total 4.50', '50'), false, 'a decimal separator with a digit before it continues the number');
  // Trailing digits cut off.
  assert.equal(has('Total 1,250.75', '1,250'), false);
  assert.equal(has('Total 1,250.75', '1,250.7'), false);
  assert.equal(has('Total 1,250.00', '1'), false);
  assert.equal(has('Total 4500', '450'), false);
  // A currency symbol or code directly next to the number.
  assert.equal(has('Total $450.00', '450.00'), true);
  assert.equal(has('Total USD450.00', '450.00'), true);
  assert.equal(has('Total 450.00USD', '450.00'), true);
  assert.equal(has('Total €1.250,00', '1.250,00', EU), true);
  assert.equal(has('Total $450.00', '$450.00'), true, 'the model may copy the symbol too');
  assert.equal(has('Total $1,450.00', '$450.00'), false);
  assert.equal(has('Total US$1,450.00', '$1,450.00'), true);
  // The number at the start or the end of the text.
  assert.equal(has('450.00 due on receipt', '450.00'), true);
  assert.equal(has('Total due 450.00', '450.00'), true);
  assert.equal(has('1450.00 due on receipt', '450.00'), false);
  assert.equal(has('Total due 450.001', '450.00'), false);
  // The amount at the end of a sentence, or followed by a comma.
  assert.equal(has('The total is 450.00. Thank you.', '450.00'), true);
  assert.equal(has('The total is 1500. Thank you.', '1500'), true, 'a currency without decimals');
  assert.equal(has('Total 450.00, due Dec 1', '450.00'), true);
  assert.equal(has('Totaal 450,00. Bedankt.', '450,00', EU), true);
  // The tenant's number format decides what a separator is.
  assert.equal(has('Totaal 1.450,00', '450,00', EU), false);
  assert.equal(has('Totaal 1.250,75', '1.250', EU), false);
  assert.equal(has('Total 1 450,00', '450,00', { decimal: ',', group: ' ' }), false);
  assert.equal(has('Total 1 450,00', '1 450,00', { decimal: ',', group: ' ' }), true);
  assert.equal(has("Total 1'450.00", '450.00', { decimal: '.', group: "'" }), false);
  // Once the number has its decimal part, only a digit continues it.
  assert.equal(has('Work 450.00,45.00 tax', '450.00'), true);
  // One whole occurrence is enough; whitespace is compared collapsed.
  assert.equal(has('Line 1,450.00\nTotal\n  450.00', '450.00'), true);
  assert.equal(has('Total 450.00', ''), false);
  // containsWritten stays a plain substring search, for text that is not an amount.
  assert.equal(containsWritten('Total: 450.00', '50.00'), true);
});

test('MR references are found by code in their canonical form', () => {
  assert.deepEqual(findMrReferences('Ref: MR-2026-0417 and mr 2026 0417 again'), ['MR-2026-0417']);
  assert.deepEqual(findMrReferences('MR2026-00417, MR-2026-1234'), ['MR-2026-0417', 'MR-2026-1234']);
  assert.deepEqual(findMrReferences('ARMR-2026-0001 or MR-26-0001'), []);
});

test('CSV: cells a spreadsheet would run are made inert, quotes are escaped', () => {
  assert.equal(csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
  assert.equal(csvCell('+1-555'), "'+1-555");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('Budi, Plumbing'), '"Budi, Plumbing"');
  assert.equal(csvCell(null), '');
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripQuotedReply } from '../text.ts';

const BODY = 'Thank you. The price is $20.';
const QUOTED = '\n\n> Hello,\n> Please send us your price for 04.54.\n';

const QUOTE_HEADERS: Readonly<Record<string, string>> = {
  'English on one line': 'On Tue, Dec 15, 2026 at 4:54 AM <buyer@example.com> wrote:',
  'English folded before the address':
    'On Tue, Dec 15, 2026 at 4:54 AM Operator Platform Procurement\n<buyer+procurement@example.com> wrote:',
  'English folded inside the address': 'On Tue, Dec 15, 2026 at 4:54 AM Operator Platform <\nbuyer@example.com> wrote:',
  'English without an address': 'On Dec 15, 2026, at 4:54 AM, Operator Platform\nProcurement wrote:',
  'Indonesian on one line': 'Pada Sel, 15 Des 2026, 04.54, <buyer@example.com> menulis:',
  'Indonesian with "pukul"': 'Pada Sel, 15 Des 2026 pukul 04.54 Operator Platform <buyer@example.com> menulis:',
  'Indonesian folded before the verb': 'Pada Sel, 15 Des 2026, 04.54, <buyer+procurement@example.com>\nmenulis:',
  'Indonesian folded over three lines':
    'Pada Sel, 15 Des 2026, 04.54, Operator Platform Procurement\n<buyer+procurement@example.com>\nmenulis:',
};

for (const [name, header] of Object.entries(QUOTE_HEADERS)) {
  test(`stripQuotedReply: removes the quote header, ${name}`, () => {
    assert.equal(stripQuotedReply(`${BODY}\n\n${header}${QUOTED}`), BODY);
    assert.equal(stripQuotedReply(`${BODY}\n\n${header}${QUOTED}`.replace(/\n/g, '\r\n')), BODY);
  });
}

test('stripQuotedReply: keeps sentences that only look like a quote header', () => {
  const sentences = [
    'On Monday the tap leaked again.\nIt is in unit 4B.',
    'Pada Senin keran bocor lagi.\nTolong kirim teknisi.',
    'Pada surat itu penyewa menulis:\nkeran dapur bocor sejak 2026.',
    'On the form the tenant\nwrote:\nkitchen tap, unit 4B.',
    'On 15 Dec 2026 at 04:54 the alarm rang.\n\nThe guard wrote:\nno smoke seen.',
  ];
  for (const sentence of sentences) {
    assert.equal(stripQuotedReply(sentence), sentence.replace(/\s+/g, ' '));
  }
});

test('stripQuotedReply: a reply that holds nothing but the quote keeps the whole text', () => {
  const onlyQuote = 'Pada Sel, 15 Des 2026, 04.54, <buyer@example.com> menulis:\n\n> Hello';
  assert.equal(stripQuotedReply(onlyQuote), onlyQuote.replace(/\s+/g, ' '));
});

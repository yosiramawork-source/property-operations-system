import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderTemplate } from '../../systems/s4-procurement/domain/templates.ts';
import { chooseQuote, judgeLive, plusTag, replyTo, s4MailKind, withinShare, spamByKind } from '../procurement-sim.ts';

test('every S4 subject is recognised in both languages, and nothing else is', () => {
  assert.deepEqual(s4MailKind('[RFQ-2026-0007-A] Request for quote'), { kind: 'invite', code: 'RFQ-2026-0007-A' });
  assert.deepEqual(s4MailKind('[RFQ-2026-0007-B] Permintaan penawaran harga'), { kind: 'invite', code: 'RFQ-2026-0007-B' });
  assert.deepEqual(s4MailKind('[RFQ-2026-0007-C] Quote deadline reminder'), { kind: 'reminder', code: 'RFQ-2026-0007-C' });
  assert.deepEqual(s4MailKind('[PO-2026-0003] Purchase order'), { kind: 'po_issue', code: 'PO-2026-0003' });
  assert.deepEqual(s4MailKind('[PO-2026-0003] Purchase order cancelled'), { kind: 'po_cancel', code: 'PO-2026-0003' });
  assert.deepEqual(s4MailKind('[RFQ-2026-0007-A] Request closed'), { kind: 'rfq_closed', code: 'RFQ-2026-0007-A' });
  assert.equal(s4MailKind('Re: [RFQ-2026-0007-A] Request for quote'), null, 'a reply is not an S4 email');
  assert.equal(s4MailKind(null), null);
});

test('the subjects S4 renders are the subjects the simulator recognises', () => {
  const office = { name: 'Office', phone: '+1 555 0100', email: 'office@example.com' };
  for (const locale of ['en', 'id']) {
    const reminder = renderTemplate({ key: 'rfq_reminder', code: 'RFQ-2026-0001-A', deadlineAt: new Date('2026-12-18T06:00:00Z'), timeZone: 'UTC', replyAddress: 'x@example.com', office }, locale);
    assert.equal(s4MailKind(reminder.subject)?.kind, 'reminder', locale);
  }
});

test('a reply goes from the alias the invitation was sent to, to its Reply-To, in its thread', () => {
  const mail = { kind: 'invite' as const, code: 'RFQ-2026-0007-A', subject: '[RFQ-2026-0007-A] Request for quote', messageId: 'abc@operator.local', to: 'sim+vendora@example.com', from: 'ops@example.com', replyTo: 'ops+procurement@example.com', folder: 'inbox' as const };
  const reply = replyTo(mail, { text: 'USD 450.00 including GST', messageId: 'q001.1@sim.local' });
  assert.deepEqual(reply, {
    from: 'sim+vendora@example.com',
    to: 'ops+procurement@example.com',
    subject: 'Re: [RFQ-2026-0007-A] Request for quote',
    text: 'USD 450.00 including GST',
    inReplyTo: '<abc@operator.local>',
    references: '<abc@operator.local>',
    messageId: '<q001.1@sim.local>',
  });
  assert.equal(replyTo({ ...mail, replyTo: null }, { text: 'x', messageId: 'y' }).to, 'ops@example.com', 'without Reply-To the vendor answers From');
  assert.equal(plusTag('sim+VendorA@example.com'), 'vendora');
  assert.equal(plusTag('sim@example.com'), null);
});

test('the simulated coordinator chooses the clearly cheapest, else the cheapest with tax, and writes why', () => {
  const quotes = [
    { quote_id: 'q1', rfq_vendor_id: 'a', status: 'active', total_minor: '45000', tax_status: 'included' as const, available_from: '2026-12-21' },
    { quote_id: 'q2', rfq_vendor_id: 'b', status: 'active', total_minor: '40000', tax_status: 'excluded' as const, available_from: null },
    { quote_id: 'q3', rfq_vendor_id: 'c', status: 'superseded', total_minor: '10000', tax_status: 'included' as const, available_from: null },
  ];
  assert.deepEqual(chooseQuote(quotes, { quoteId: 'q1' }), { quoteId: 'q1', amountMinor: 45_000, taxBasis: 'included', startDate: '2026-12-21', reason: null });
  const notComparable = chooseQuote(quotes, { quoteId: null })!;
  assert.equal(notComparable.quoteId, 'q1');
  assert.match(notComparable.reason!, /not directly comparable/);
  const onlyExcluded = chooseQuote([quotes[1]!], { quoteId: null })!;
  assert.equal(onlyExcluded.amountMinor, 44_000, '10% GST added');
  assert.match(onlyExcluded.reason!, /only quote.*GST added/);
  assert.equal(chooseQuote([quotes[2]!], { quoteId: null }), null, 'no active quote, no choice');
});

test('judging S4 live: only a wrong or unexpected automatic price is a failure', () => {
  const record = { gate: 'record', totalMinor: 45_000, status: 'recorded' as const };
  const review = { gate: 'review:conditional_price+missing_total', totalMinor: null, status: 'needs_review' as const };
  assert.equal(judgeLive(record, { status: 'recorded', reviewReasons: [], quoteTotalMinor: 45_000, recordedBy: null }, 3), 'as_expected');
  assert.equal(judgeLive(record, { status: 'recorded', reviewReasons: [], quoteTotalMinor: 4_500, recordedBy: null }, 3), 'wrong_price');
  assert.equal(judgeLive(record, { status: 'needs_review', reviewReasons: ['ambiguous_amount'], quoteTotalMinor: null, recordedBy: null }, 3), 'queued_unexpectedly');
  assert.equal(judgeLive(review, { status: 'recorded', reviewReasons: [], quoteTotalMinor: 9_000, recordedBy: null }, 3), 'recorded_unexpectedly');
  assert.equal(judgeLive(review, { status: 'needs_review', reviewReasons: ['missing_total', 'conditional_price'], quoteTotalMinor: null, recordedBy: null }, 3), 'as_expected');
  assert.equal(judgeLive(review, { status: 'recorded', reviewReasons: ['missing_total', 'conditional_price'], quoteTotalMinor: 36_000, recordedBy: 'Sari' }, 3), 'as_expected', 'a person recorded it after the queue');
  assert.equal(judgeLive(review, { status: 'needs_review', reviewReasons: ['rfq_not_open'], quoteTotalMinor: null, recordedBy: null }, 3), 'other_reasons');
  assert.equal(judgeLive(record, null, 3), 'pending');
  assert.equal(judgeLive(record, null, 30), 'missing');
  assert.equal(withinShare([10, 20, 400], 300), 2 / 3);
  assert.equal(withinShare([], 300), null);
});

test('spam is counted per kind of S4 email', () => {
  const mail = [
    { kind: 'invite' as const, folder: 'spam' as const },
    { kind: 'invite' as const, folder: 'inbox' as const },
    { kind: 'po_issue' as const, folder: 'inbox' as const },
  ];
  assert.equal(spamByKind(mail), 'invite 1/2, po_issue 0/1');
  assert.equal(spamByKind([]), '');
});

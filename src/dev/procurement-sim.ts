/**
 * The pure parts of `npm run simulate:procurement` (S4 plan task 10): reading
 * what S4 sent to a simulated vendor, writing the vendor's reply, choosing a
 * quote as staff would, and judging what S4 did against the generator's
 * expectation. No mail, no database, no clock: tested in
 * __tests__/procurement-sim.test.ts.
 */
import type { QuoteScenario } from './quote-scenarios.ts';

/** What S4 sends, recognised by subject in both languages (S4 templates). */
export type S4MailKind = 'invite' | 'reminder' | 'po_issue' | 'po_cancel' | 'rfq_closed';

const SUBJECTS: [S4MailKind, RegExp][] = [
  ['invite', /^\[(RFQ-\d{4}-\d{4}-[A-C])\] (?:Request for quote|Permintaan penawaran harga)$/],
  ['reminder', /^\[(RFQ-\d{4}-\d{4}-[A-C])\] (?:Quote deadline reminder|Pengingat batas penawaran)$/],
  ['po_cancel', /^\[(PO-\d{4}-\d{4})\] (?:Purchase order cancelled|Pesanan dibatalkan)$/],
  ['po_issue', /^\[(PO-\d{4}-\d{4})\] (?:Purchase order|Pesanan pekerjaan)$/],
  ['rfq_closed', /^\[(RFQ-\d{4}-\d{4}-[A-C])\] (?:Request closed|Permintaan ditutup)$/],
];

export function s4MailKind(subject: string | null | undefined): { kind: S4MailKind; code: string } | null {
  const text = (subject ?? '').trim();
  for (const [kind, pattern] of SUBJECTS) {
    const match = text.match(pattern);
    if (match) return { kind, code: match[1]! };
  }
  return null;
}

/** `name+vendora@gmail.com` → `vendora`; the only part of an alias the logs keep. */
export function plusTag(address: string): string | null {
  const local = address.split('@')[0] ?? '';
  const plus = local.indexOf('+');
  return plus === -1 ? null : local.slice(plus + 1).toLowerCase();
}

/** One email S4 sent, as the simulated vendor's inbox shows it. */
export type ReceivedS4Mail = {
  kind: S4MailKind;
  code: string;
  subject: string;
  messageId: string;
  to: string;
  from: string;
  replyTo: string | null;
  /** Where it arrived: Gmail may file S4's email as spam, as a vendor's mailbox may (deliverability). */
  folder: 'inbox' | 'spam';
};

export type OutboundReply = {
  from: string;
  to: string;
  subject: string;
  text: string;
  inReplyTo: string;
  references: string;
  messageId: string;
};

const bracketed = (id: string): string => `<${id.replace(/[<>]/g, '')}>`;

/**
 * The vendor's reply to an invitation: From the alias it was sent to, To the
 * Reply-To (S4's address), in the invitation's thread. `to` can be forced for
 * the chaos cases (the base address, From instead of Reply-To).
 */
export function replyTo(mail: ReceivedS4Mail, input: { text: string; messageId: string; from?: string; to?: string; subject?: string }): OutboundReply {
  return {
    from: input.from ?? mail.to,
    to: input.to ?? mail.replyTo ?? mail.from,
    subject: input.subject ?? `Re: ${mail.subject}`,
    text: input.text,
    inReplyTo: bracketed(mail.messageId),
    references: bracketed(mail.messageId),
    messageId: bracketed(input.messageId),
  };
}

/** One quote as GET /internal/procurement/rfqs/:id lists it. */
export type ApiQuote = {
  quote_id: string;
  rfq_vendor_id: string;
  status: string;
  total_minor: string | number;
  tax_status: 'included' | 'excluded' | 'not_stated';
  available_from: string | null;
};

export type Selection = { quoteId: string; amountMinor: number; taxBasis: 'included' | 'not_applicable'; startDate: string | null; reason: string | null };

/**
 * What a careful coordinator chooses: the clearly cheapest when there is one;
 * otherwise the cheapest quote that includes tax; otherwise the cheapest,
 * adding 10% GST to a price written without it. A reason is written whenever
 * the choice is not the clearly cheapest (S4 asks for it anyway).
 */
export function chooseQuote(quotes: readonly ApiQuote[], clearlyCheapest: { quoteId: string | null }): Selection | null {
  const active = quotes.filter((q) => q.status === 'active');
  if (active.length === 0) return null;
  const byPrice = [...active].sort((a, b) => Number(a.total_minor) - Number(b.total_minor));
  const chosen = active.find((q) => q.quote_id === clearlyCheapest.quoteId) ?? byPrice.find((q) => q.tax_status === 'included') ?? byPrice[0]!;
  const total = Number(chosen.total_minor);
  const amountMinor = chosen.tax_status === 'excluded' ? Math.round(total * 1.1) : total;
  const taxBasis = chosen.tax_status === 'not_stated' ? 'not_applicable' : 'included';
  const notes: string[] = [];
  if (chosen.quote_id !== clearlyCheapest.quoteId) notes.push(active.length < 2 ? 'only quote received' : 'prices not directly comparable; cheapest with tax included');
  if (chosen.tax_status === 'excluded') notes.push('10% GST added to the quoted price');
  if (chosen.tax_status === 'not_stated') notes.push('vendor confirmed by phone that no tax is charged');
  return { quoteId: chosen.quote_id, amountMinor, taxBasis, startDate: chosen.available_from, reason: notes.length > 0 ? `simulator: ${notes.join('; ')}` : null };
}

/** What S4 did with one reply, read from the database by the reply's Message-ID. */
export type LiveOutcome = { status: string; reviewReasons: string[]; quoteTotalMinor: number | null; recordedBy: string | null } | null;

export type LiveVerdict = 'as_expected' | 'pending' | 'missing' | 'wrong_price' | 'recorded_unexpectedly' | 'queued_unexpectedly' | 'other_reasons';

/**
 * The generator says what S4 decides for a perfect copy. Live, the model may
 * copy less well (queued_unexpectedly: safe, costs a person) or the request
 * may have moved on (other_reasons). Only wrong_price and
 * recorded_unexpectedly are failures of AC-4.
 */
export function judgeLive(expected: QuoteScenario['expected'], outcome: LiveOutcome, ageMinutes: number): LiveVerdict {
  if (outcome === null) return ageMinutes < 10 ? 'pending' : 'missing';
  if (outcome.status === 'received') return 'pending';
  const automatic = outcome.quoteTotalMinor !== null && outcome.recordedBy === null;
  if (automatic) {
    if (expected.status !== 'recorded') return 'recorded_unexpectedly';
    return outcome.quoteTotalMinor === expected.totalMinor ? 'as_expected' : 'wrong_price';
  }
  if (expected.status === 'recorded') return 'queued_unexpectedly';
  const want = expected.gate.replace(/^review:/, '').split('+').sort().join('+');
  const got = [...outcome.reviewReasons].sort().join('+');
  return want === got ? 'as_expected' : 'other_reasons';
}

/** Share of replies processed within the limit (AC-14: 95% within 5 minutes). */
/** How many of S4's emails arrived in Spam, per kind ("invite 6/6"). */
export function spamByKind(mail: readonly Pick<ReceivedS4Mail, 'kind' | 'folder'>[]): string {
  const kinds = [...new Set(mail.map((m) => m.kind))];
  return kinds.map((kind) => `${kind} ${mail.filter((m) => m.kind === kind && m.folder === 'spam').length}/${mail.filter((m) => m.kind === kind).length}`).join(', ');
}

export function withinShare(seconds: readonly number[], limitSeconds: number): number | null {
  if (seconds.length === 0) return null;
  return seconds.filter((s) => s <= limitSeconds).length / seconds.length;
}

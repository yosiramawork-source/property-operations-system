/**
 * The deterministic checks of design §6. Check 1 always runs first, so even an
 * unreadable reply is recorded as the right vendor's. The flow stops at
 * `unknown_sender`, `unreadable`, `multiple_documents` (the model is never
 * called for these) and `extraction_failed`; every other check always runs, so
 * staff see every problem at once. Only a reply that passes all of them is
 * recorded without a person (rules §2.3).
 */
import type { HitlReason } from '../../../platform/orchestration/types.ts';
import type { TextStatus } from '../../../platform/documents/pdf-text.ts';
import { checkArithmetic } from '../../../shared/arithmetic.ts';
import { parseWrittenDate, type DateOrder } from '../../../shared/dates.ts';
import { exponentOf, parseAmount, resolveCurrency, type NumberFormat } from '../../../shared/money.ts';
import { collapseWhitespace } from '../../../shared/text.ts';
import { containsWritten, containsWrittenAmount, findWrittenAmount } from '../../../shared/written.ts';
import type { VendorReplyExtraction } from './extraction-schema.ts';
import type { Identification } from './identify.ts';
import { scanMoney, type MoneyToken } from './money-scan.ts';

export const CHECK_KEYS = [
  'vendor_identified',
  'text_usable',
  'documents',
  'extraction_valid',
  'rfq_accepting',
  'is_quote',
  'total_in_text',
  'amounts_explained',
  'arithmetic',
  'currency',
  'price_firm',
  'first_quote',
] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];

export type ReviewReason =
  | 'unknown_sender'
  | 'sender_mismatch'
  | 'reference_conflict'
  | 'address_only'
  | 'unreadable'
  | 'multiple_documents'
  | 'unread_attachment'
  | 'extraction_failed'
  | 'rfq_not_open'
  | 'po_exists'
  | 'vendor_declined'
  | 'vendor_question'
  | 'po_answer'
  | 'not_a_quote'
  | 'low_kind_confidence'
  | 'missing_total'
  | 'amount_not_in_text'
  | 'ambiguous_amount'
  | 'arithmetic_mismatch'
  | 'currency_mismatch'
  | 'conditional_price'
  | 'revised_quote';

/** Which platform HITL reason each review reason is filed under (design §6, last column). */
export const PLATFORM_REASON: Record<ReviewReason, HitlReason> = {
  unknown_sender: 'rule_conflict',
  sender_mismatch: 'rule_conflict',
  reference_conflict: 'rule_conflict',
  address_only: 'rule_conflict',
  unreadable: 'low_confidence',
  multiple_documents: 'rule_conflict',
  unread_attachment: 'rule_conflict',
  extraction_failed: 'low_confidence',
  rfq_not_open: 'rule_conflict',
  po_exists: 'rule_conflict',
  vendor_declined: 'rule_conflict',
  vendor_question: 'rule_conflict',
  po_answer: 'rule_conflict',
  not_a_quote: 'rule_conflict',
  low_kind_confidence: 'low_confidence',
  missing_total: 'low_confidence',
  amount_not_in_text: 'rule_conflict',
  ambiguous_amount: 'rule_conflict',
  arithmetic_mismatch: 'rule_conflict',
  currency_mismatch: 'rule_conflict',
  conditional_price: 'rule_conflict',
  revised_quote: 'rule_conflict',
};

export type CheckResult = {
  key: CheckKey;
  result: 'pass' | 'fail' | 'skip';
  reason?: ReviewReason;
  detail?: Record<string, unknown>;
};

/** `rule_conflict` first, then `low_confidence` (design §6, "Bila beberapa cek gagal"). */
export function platformReasonFor(reasons: readonly ReviewReason[]): HitlReason {
  return reasons.some((reason) => PLATFORM_REASON[reason] === 'rule_conflict') ? 'rule_conflict' : 'low_confidence';
}

/** The decision after the checks: record the quote, or a person reads it with every reason. */
export function gate(results: readonly CheckResult[]): { decision: 'record' } | { decision: 'review'; reasons: ReviewReason[]; hitlReason: HitlReason } {
  const reasons = [...new Set(results.filter((r) => r.result === 'fail' && r.reason).map((r) => r.reason!))];
  if (reasons.length === 0) return { decision: 'record' };
  return { decision: 'review', reasons, hitlReason: platformReasonFor(reasons) };
}

// ---------------------------------------------------------------------------
// The source text and checks 1–3: before any model is called.

export type DocumentFact = { filename: string | null; textStatus: TextStatus; text: string | null };
export type AttachmentFact = { filename: string | null; mimeType: string };

/**
 * The text every "is it written" check reads: the email (subject and body,
 * quoted replies already removed by the platform) and the PDF text, with their
 * own labels (design §5.1). Unlike S2, the email body that comes with a PDF is
 * read too: vendors write price conditions there.
 */
export function sourceText(input: { subject: string | null; body: string | null; documents: readonly DocumentFact[] }): string {
  const parts = [`[email]\n${[input.subject, input.body].filter((p) => p && p.trim()).join('\n')}`];
  for (const document of input.documents) {
    if (document.textStatus === 'ok' && document.text) parts.push(`[pdf ${document.filename ?? 'document.pdf'}]\n${document.text}`);
  }
  return parts.join('\n\n');
}

const MAX_SOURCE_CHARS = 20_000;
const WORD_OR_EXCEL = /\.(docx?|xlsx?|odt|ods|rtf)$/i;
const WORD_OR_EXCEL_MIME = /(msword|wordprocessingml|ms-excel|spreadsheetml|opendocument)/i;

/** Check 1: design §5.2, decided before this. */
export function checkVendorIdentified(identification: Identification): CheckResult {
  if (identification.result === 'known') {
    return { key: 'vendor_identified', result: 'pass', detail: { invitation: identification.invitation.code, source: identification.source } };
  }
  return {
    key: 'vendor_identified',
    result: 'fail',
    reason: identification.reason,
    detail: { proposed: identification.proposed?.code ?? null, candidates: identification.candidates },
  };
}

/** Check 2: some text, a readable PDF if there is one, and not too much. */
export function checkTextUsable(input: { body: string | null; documents: readonly DocumentFact[]; source: string }): CheckResult {
  const unreadable = input.documents.filter((d) => d.textStatus !== 'ok').map((d) => ({ filename: d.filename, status: d.textStatus }));
  if (unreadable.length > 0) return { key: 'text_usable', result: 'fail', reason: 'unreadable', detail: { documents: unreadable } };
  const bodyChars = (input.body ?? '').replace(/\s/g, '').length;
  const readablePdf = input.documents.some((d) => d.textStatus === 'ok');
  if (bodyChars < 10 && !readablePdf) return { key: 'text_usable', result: 'fail', reason: 'unreadable', detail: { body_chars: bodyChars } };
  const chars = input.source.replace(/\s/g, '').length;
  if (chars > MAX_SOURCE_CHARS) return { key: 'text_usable', result: 'fail', reason: 'unreadable', detail: { chars, max: MAX_SOURCE_CHARS } };
  return { key: 'text_usable', result: 'pass', detail: { chars } };
}

/** Check 3: at most one PDF and no Word or Excel file. Images are only recorded (signatures carry logos). */
export function checkDocuments(input: { documents: readonly DocumentFact[]; otherAttachments: readonly AttachmentFact[] }): CheckResult {
  if (input.documents.length > 1) return { key: 'documents', result: 'fail', reason: 'multiple_documents', detail: { pdfs: input.documents.length } };
  const office = input.otherAttachments.filter((a) => WORD_OR_EXCEL.test(a.filename ?? '') || WORD_OR_EXCEL_MIME.test(a.mimeType));
  if (office.length > 0) return { key: 'documents', result: 'fail', reason: 'unread_attachment', detail: { files: office.map((a) => a.filename) } };
  return { key: 'documents', result: 'pass', detail: { pdfs: input.documents.length, other: input.otherAttachments.length } };
}

/** Checks 1–3, and whether the flow stops before the model (design §6). */
export function preChecks(input: {
  identification: Identification;
  subject: string | null;
  body: string | null;
  documents: readonly DocumentFact[];
  otherAttachments: readonly AttachmentFact[];
}): { results: CheckResult[]; source: string; stop: boolean } {
  const source = sourceText(input);
  const results = [
    checkVendorIdentified(input.identification),
    checkTextUsable({ body: input.body, documents: input.documents, source }),
    checkDocuments(input),
  ];
  const stop = results.some((r) => r.reason === 'unknown_sender' || r.reason === 'unreadable' || r.reason === 'multiple_documents');
  return { results, source, stop };
}

// ---------------------------------------------------------------------------
// Values the model copied: kept only when written (design §5.3 rule 2).

export type IgnoredValue = { field: string; reason: 'not_written' };

/**
 * Drops every copied value that is not literally in the source text and
 * records it (`model_value_ignored`). The total is kept as copied: check 7
 * decides about it and names the problem (`amount_not_in_text`).
 */
export function keepWrittenValues(
  extraction: VendorReplyExtraction,
  source: string,
  format: NumberFormat,
): { value: VendorReplyExtraction; ignored: IgnoredValue[] } {
  const ignored: IgnoredValue[] = [];
  const amount = (field: string, written: string | null): string | null => {
    if (written === null) return null;
    if (containsWrittenAmount(source, written, format)) return written;
    ignored.push({ field, reason: 'not_written' });
    return null;
  };
  const text = (field: string, written: string | null): string | null => {
    if (written === null) return null;
    if (containsWritten(source.toLowerCase(), written.toLowerCase())) return written;
    ignored.push({ field, reason: 'not_written' });
    return null;
  };
  const lines = extraction.lines.map((line, index) => ({
    description: line.description,
    quantity: text(`lines.${index}.quantity`, line.quantity),
    unit_price: amount(`lines.${index}.unit_price`, line.unit_price),
    amount: amount(`lines.${index}.amount`, line.amount),
  }));
  return {
    value: {
      ...extraction,
      subtotal_as_written: amount('subtotal_as_written', extraction.subtotal_as_written),
      tax_as_written: amount('tax_as_written', extraction.tax_as_written),
      lines,
      currency_as_written: text('currency_as_written', extraction.currency_as_written),
      tax_statement_as_written: text('tax_statement_as_written', extraction.tax_statement_as_written),
      price_condition_as_written: text('price_condition_as_written', extraction.price_condition_as_written),
      available_from_as_written: text('available_from_as_written', extraction.available_from_as_written),
      valid_until_as_written: text('valid_until_as_written', extraction.valid_until_as_written),
    },
    ignored,
  };
}

// ---------------------------------------------------------------------------
// Information that does not hold a message (design §6, last table).

export type TaxStatus = 'included' | 'excluded' | 'not_stated';

const TAX_WORD = '(?:gst|vat|tax(?:es)?|ppn|pajak|sales tax)';
const EXCLUDED = [
  new RegExp(`(?:\\bexcl(?:\\.|uding|usive)?|\\bex\\.?|\\bplus|\\+|\\bbefore|\\bnot including|\\bdoes not include)\\s*(?:of\\s+)?${TAX_WORD}\\b`, 'i'),
  new RegExp(`\\b${TAX_WORD}\\s+(?:not included|excluded|exclusive|extra|additional|is extra)\\b`, 'i'),
  /\b(?:belum|tidak)\s+termasuk\s+(?:ppn|pajak)\b/i,
  /\b(?:ppn|pajak)\s+(?:belum|tidak)\s+termasuk\b/i,
];
const INCLUDED = [
  new RegExp(`\\b(?:incl(?:\\.|uding|usive)?|inc\\.?|includes?)\\s*(?:of\\s+)?(?:all\\s+)?${TAX_WORD}\\b`, 'i'),
  new RegExp(`\\b${TAX_WORD}\\s+(?:included|inclusive|incl\\.?)`, 'i'),
  /\btermasuk\s+(?:ppn|pajak)\b/i,
  /\b(?:ppn|pajak)\s+(?:sudah\s+)?termasuk\b/i,
];

/** "incl. GST" → included; "plus tax" → excluded; anything code does not know → not stated (rules §2.5). */
export function taxStatusOf(statement: string | null): TaxStatus {
  if (!statement) return 'not_stated';
  if (EXCLUDED.some((pattern) => pattern.test(statement))) return 'excluded';
  if (INCLUDED.some((pattern) => pattern.test(statement))) return 'included';
  return 'not_stated';
}

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The configured conditional words found as whole words or phrases (check 11); "from" and "or" are never on the list. */
export function conditionalTermsIn(source: string, terms: readonly string[]): string[] {
  const text = collapseWhitespace(source).toLowerCase();
  const found: string[] = [];
  for (const raw of terms) {
    const term = collapseWhitespace(raw).toLowerCase();
    if (term === '') continue;
    const before = /^[a-z0-9]/.test(term) ? '(?<![a-z0-9])' : '';
    const after = /[a-z0-9]$/.test(term) ? '(?![a-z0-9])' : '';
    if (new RegExp(`${before}${escapeRegex(term)}${after}`).test(text) && !found.includes(term)) found.push(term);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Checks 4–12.

export type QuoteContext = {
  rfqStatus: string | null;
  hasActivePo: boolean;
  invitationHasActiveQuote: boolean | null;
  tenantCurrency: string;
  numberFormat: NumberFormat;
  dateOrder: DateOrder;
  kindConfidenceMin: number;
  conditionalTerms: readonly string[];
  deadlineAt: Date | null;
  receivedAt: Date;
};

/** What a recorded quote would hold (schema §8). */
export type QuoteValues = {
  totalMinor: number | null;
  totalAsWritten: string | null;
  currency: string;
  currencyAssumed: boolean;
  subtotalMinor: number | null;
  taxMinor: number | null;
  taxStatus: TaxStatus;
  availableFrom: string | null;
  availableFromAsWritten: string | null;
  validUntil: string | null;
  validUntilAsWritten: string | null;
  isConditional: boolean;
  conditionAsWritten: string | null;
  isLate: boolean;
};

export type ParsedLine = { quantity: string | null; unitPriceMinor: number | null; amountMinor: number | null };

type ParsedAmounts = {
  total: { written: string | null; minor: number | null; problem: string | null };
  subtotalMinor: number | null;
  taxMinor: number | null;
  lines: ParsedLine[];
};

function parsedAmounts(extraction: VendorReplyExtraction, format: NumberFormat, exponent: number): ParsedAmounts {
  const minorOf = (written: string | null): number | null => {
    if (written === null) return null;
    const parsed = parseAmount(written, format, exponent);
    return parsed.ok ? parsed.minor : null;
  };
  const totalParsed = extraction.total_as_written === null ? null : parseAmount(extraction.total_as_written, format, exponent);
  return {
    total: {
      written: extraction.total_as_written,
      minor: totalParsed?.ok ? totalParsed.minor : null,
      problem: totalParsed && !totalParsed.ok ? totalParsed.reason : null,
    },
    subtotalMinor: minorOf(extraction.subtotal_as_written),
    taxMinor: minorOf(extraction.tax_as_written),
    lines: extraction.lines.map((line) => ({ quantity: line.quantity, unitPriceMinor: minorOf(line.unit_price), amountMinor: minorOf(line.amount) })),
  };
}

/** Check 5: the request still takes quotes. */
export function checkRfqAccepting(context: Pick<QuoteContext, 'rfqStatus' | 'hasActivePo'>): CheckResult {
  if (context.rfqStatus === null) return { key: 'rfq_accepting', result: 'skip', detail: { why: 'no invitation' } };
  if (context.rfqStatus !== 'open') return { key: 'rfq_accepting', result: 'fail', reason: 'rfq_not_open', detail: { status: context.rfqStatus } };
  if (context.hasActivePo) return { key: 'rfq_accepting', result: 'fail', reason: 'po_exists' };
  return { key: 'rfq_accepting', result: 'pass' };
}

const KIND_REASON: Record<Exclude<VendorReplyExtraction['message_kind'], 'quote'>, ReviewReason> = {
  decline: 'vendor_declined',
  question: 'vendor_question',
  po_answer: 'po_answer',
  other: 'not_a_quote',
};

/** Check 6: a quote, and the model is sure enough. */
export function checkIsQuote(extraction: VendorReplyExtraction, minimum: number): CheckResult {
  const confidence = extraction.confidence.message_kind;
  if (extraction.message_kind !== 'quote') {
    return { key: 'is_quote', result: 'fail', reason: KIND_REASON[extraction.message_kind], detail: { kind: extraction.message_kind, confidence } };
  }
  if (confidence < minimum) return { key: 'is_quote', result: 'fail', reason: 'low_kind_confidence', detail: { confidence, minimum } };
  return { key: 'is_quote', result: 'pass', detail: { confidence } };
}

/**
 * Check 7: the total is there, more than 0, and written in the source as a
 * whole money amount: not part of a longer number, not a plain "400", and not
 * only with a minus sign, brackets or "CR" (the gap found in S2's fix
 * 78bd673, closed here from the start).
 */
export function checkTotalInText(amounts: ParsedAmounts, source: string, tokens: readonly MoneyToken[], format: NumberFormat): CheckResult {
  // Both scanMoney and findWrittenAmount give positions in the whitespace-collapsed source, so they compare.
  const { written, minor, problem } = amounts.total;
  if (written === null) return { key: 'total_in_text', result: 'fail', reason: 'missing_total', detail: { why: 'no total' } };
  if (problem === 'negative') return { key: 'total_in_text', result: 'fail', reason: 'amount_not_in_text', detail: { written, why: 'negative' } };
  if (minor === null || minor <= 0) return { key: 'total_in_text', result: 'fail', reason: 'missing_total', detail: { written, why: problem ?? 'not more than 0' } };
  const at = findWrittenAmount(source, written, format).at;
  if (at.length === 0) return { key: 'total_in_text', result: 'fail', reason: 'amount_not_in_text', detail: { written, why: 'not written' } };
  const covering = tokens.filter((token) => at.some((place) => token.start < place.end && place.start < token.end) && token.minor === minor);
  if (covering.some((token) => !token.negative)) return { key: 'total_in_text', result: 'pass', detail: { written, minor } };
  if (covering.length > 0) return { key: 'total_in_text', result: 'fail', reason: 'amount_not_in_text', detail: { written, why: 'negative' } };
  return { key: 'total_in_text', result: 'fail', reason: 'amount_not_in_text', detail: { written, why: 'not written as money' } };
}

/**
 * Check 8: every other money amount is the subtotal, the tax, or part of a
 * price line, and none is larger than the total. Together with check 9 this
 * catches two prices in one email and charges left out of the total.
 */
export function checkAmountsExplained(amounts: ParsedAmounts, tokens: readonly MoneyToken[]): CheckResult {
  const total = amounts.total.minor;
  if (total === null || total <= 0) return { key: 'amounts_explained', result: 'skip', detail: { why: 'no total' } };
  const explained = new Set<number>([total]);
  if (amounts.subtotalMinor !== null) explained.add(amounts.subtotalMinor);
  if (amounts.taxMinor !== null) explained.add(amounts.taxMinor);
  for (const line of amounts.lines) {
    if (line.amountMinor !== null) explained.add(line.amountMinor);
    if (line.unitPriceMinor !== null) explained.add(line.unitPriceMinor);
  }
  const unexplained = tokens.filter((token) => token.negative || !explained.has(token.minor)).map((token) => token.written);
  const larger = tokens.filter((token) => token.minor > total).map((token) => token.written);
  if (unexplained.length > 0 || larger.length > 0) {
    return { key: 'amounts_explained', result: 'fail', reason: 'ambiguous_amount', detail: { unexplained: [...new Set(unexplained)], larger_than_total: [...new Set(larger)] } };
  }
  return { key: 'amounts_explained', result: 'pass', detail: { amounts: tokens.length } };
}

/** Check 9: S2's arithmetic rule (src/shared/arithmetic.ts). */
export function checkQuoteArithmetic(input: { subtotalMinor: number | null; taxMinor: number | null; totalMinor: number | null; lines: readonly ParsedLine[] }): CheckResult {
  const outcome = checkArithmetic(input);
  if (outcome === null) return { key: 'arithmetic', result: 'skip', detail: { why: 'no total' } };
  if (outcome.problems.length > 0) {
    return { key: 'arithmetic', result: 'fail', reason: 'arithmetic_mismatch', detail: { problems: outcome.problems, skipped: outcome.skipped } };
  }
  return { key: 'arithmetic', result: 'pass', ...(outcome.skipped.length > 0 ? { detail: { skipped: outcome.skipped } } : {}) };
}

/** Check 10: the tenant's currency; none written means the tenant's, recorded as an assumption. */
export function checkCurrency(written: string | null, tenantCurrency: string): { check: CheckResult; currency: string; assumed: boolean } {
  const resolved = resolveCurrency(written, tenantCurrency);
  if (!resolved.ok) {
    return { check: { key: 'currency', result: 'fail', reason: 'currency_mismatch', detail: { written: resolved.written } }, currency: tenantCurrency, assumed: false };
  }
  if (resolved.currency !== tenantCurrency) {
    return {
      check: { key: 'currency', result: 'fail', reason: 'currency_mismatch', detail: { currency: resolved.currency, tenant: tenantCurrency } },
      currency: resolved.currency,
      assumed: false,
    };
  }
  return { check: { key: 'currency', result: 'pass', detail: { currency: resolved.currency, assumed: resolved.assumed } }, currency: resolved.currency, assumed: resolved.assumed };
}

/** Check 11: no conditional word in the source, and the model found no price condition. */
export function checkPriceFirm(source: string, terms: readonly string[], modelCondition: string | null): CheckResult {
  const found = conditionalTermsIn(source, terms);
  if (found.length > 0 || modelCondition !== null) {
    return { key: 'price_firm', result: 'fail', reason: 'conditional_price', detail: { terms: found, condition: modelCondition } };
  }
  return { key: 'price_firm', result: 'pass' };
}

/** Check 12: the invitation has no active quote yet. */
export function checkFirstQuote(hasActiveQuote: boolean | null): CheckResult {
  if (hasActiveQuote === null) return { key: 'first_quote', result: 'skip', detail: { why: 'no invitation' } };
  return hasActiveQuote ? { key: 'first_quote', result: 'fail', reason: 'revised_quote' } : { key: 'first_quote', result: 'pass' };
}

export type ExtractionOutcome = { ok: true; value: VendorReplyExtraction } | { ok: false; errors: string[] };

/**
 * Checks 4–12 on the model's answer (or the failure to get one), and the
 * values a quote would be recorded with.
 */
export function quoteChecks(
  extraction: ExtractionOutcome,
  source: string,
  context: QuoteContext,
): { results: CheckResult[]; values: QuoteValues | null; lines: ParsedLine[]; modelCondition: string | null; ignored: IgnoredValue[]; stop: boolean } {
  if (!extraction.ok) {
    return {
      results: [{ key: 'extraction_valid', result: 'fail', reason: 'extraction_failed', detail: { errors: extraction.errors.slice(0, 10) } }],
      values: null,
      lines: [],
      modelCondition: null,
      ignored: [],
      stop: true,
    };
  }
  const exponent = exponentOf(context.tenantCurrency);
  const kept = keepWrittenValues(extraction.value, source, context.numberFormat);
  const value = kept.value;
  const amounts = parsedAmounts(value, context.numberFormat, exponent);
  const { tokens } = scanMoney(source, context.numberFormat, exponent);
  const currency = checkCurrency(value.currency_as_written, context.tenantCurrency);
  const priceFirm = checkPriceFirm(source, context.conditionalTerms, value.price_condition_as_written);
  // "We accept PO-2026-0003" has no price, and a missing or revised price is then not a
  // problem to show staff (laptop phase, finding 9). The message still goes to a person
  // (`po_answer`). Any amount in the text, seen by the model or only by code, brings both checks back.
  const answerOnly = value.message_kind === 'po_answer' && amounts.total.written === null && tokens.length === 0;
  const notAQuote = { why: 'answers a purchase order, no amount written' };
  const results: CheckResult[] = [
    { key: 'extraction_valid', result: 'pass', ...(kept.ignored.length > 0 ? { detail: { model_value_ignored: kept.ignored } } : {}) },
    checkRfqAccepting(context),
    checkIsQuote(value, context.kindConfidenceMin),
    answerOnly ? { key: 'total_in_text', result: 'skip', detail: notAQuote } : checkTotalInText(amounts, source, tokens, context.numberFormat),
    checkAmountsExplained(amounts, tokens),
    checkQuoteArithmetic({ subtotalMinor: amounts.subtotalMinor, taxMinor: amounts.taxMinor, totalMinor: amounts.total.minor, lines: amounts.lines }),
    currency.check,
    priceFirm,
    answerOnly ? { key: 'first_quote', result: 'skip', detail: notAQuote } : checkFirstQuote(context.invitationHasActiveQuote),
  ];
  const conditionTerms = (priceFirm.detail?.terms as string[] | undefined) ?? [];
  const values: QuoteValues = {
    totalMinor: amounts.total.minor !== null && amounts.total.minor > 0 ? amounts.total.minor : null,
    totalAsWritten: amounts.total.written,
    currency: currency.currency,
    currencyAssumed: currency.assumed,
    subtotalMinor: amounts.subtotalMinor,
    taxMinor: amounts.taxMinor,
    taxStatus: taxStatusOf(value.tax_statement_as_written),
    availableFrom: parseWrittenDate(value.available_from_as_written, context.dateOrder),
    availableFromAsWritten: value.available_from_as_written,
    validUntil: parseWrittenDate(value.valid_until_as_written, context.dateOrder),
    validUntilAsWritten: value.valid_until_as_written,
    isConditional: priceFirm.result === 'fail',
    conditionAsWritten: value.price_condition_as_written ?? (conditionTerms.length > 0 ? conditionTerms.join(', ') : null),
    isLate: context.deadlineAt !== null && context.receivedAt.getTime() > context.deadlineAt.getTime(),
  };
  return { results, values, lines: amounts.lines, modelCondition: value.price_condition_as_written, ignored: kept.ignored, stop: false };
}

/** A person's correction in an `edit` decision (design §9). Typed values are `human` and skip checks 7–8. */
export type HumanCorrection = {
  totalMinor?: number;
  taxStatus?: TaxStatus;
  availableFrom?: string | null;
  validUntil?: string | null;
};

/**
 * Round 2 after an `edit`: checks 5 and 9–12 again with the corrected values
 * (design §9). Failures here do not stop a person from recording the quote
 * (they become `overridden_checks`), except the hard guards of design §9.
 */
export function recheckAfterEdit(input: {
  values: QuoteValues;
  correction: HumanCorrection;
  source: string;
  context: Pick<QuoteContext, 'rfqStatus' | 'hasActivePo' | 'invitationHasActiveQuote' | 'tenantCurrency' | 'conditionalTerms'>;
  lines: readonly ParsedLine[];
  modelCondition: string | null;
}): { results: CheckResult[]; values: QuoteValues; totalSource: 'model' | 'human' } {
  const corrected: QuoteValues = { ...input.values };
  let totalSource: 'model' | 'human' = input.values.totalAsWritten === null ? 'human' : 'model';
  if (input.correction.totalMinor !== undefined && input.correction.totalMinor !== input.values.totalMinor) {
    corrected.totalMinor = input.correction.totalMinor;
    corrected.totalAsWritten = null;
    totalSource = 'human';
  }
  if (input.correction.taxStatus !== undefined) corrected.taxStatus = input.correction.taxStatus;
  if (input.correction.availableFrom !== undefined) corrected.availableFrom = input.correction.availableFrom;
  if (input.correction.validUntil !== undefined) corrected.validUntil = input.correction.validUntil;
  const priceFirm = checkPriceFirm(input.source, input.context.conditionalTerms, input.modelCondition);
  const arithmetic: CheckResult =
    totalSource === 'human'
      ? { key: 'arithmetic', result: 'skip', detail: { why: 'total typed by a person' } }
      : checkQuoteArithmetic({ subtotalMinor: corrected.subtotalMinor, taxMinor: corrected.taxMinor, totalMinor: corrected.totalMinor, lines: input.lines });
  const currencyCheck: CheckResult =
    corrected.currency === input.context.tenantCurrency
      ? { key: 'currency', result: 'pass', detail: { currency: corrected.currency, assumed: corrected.currencyAssumed } }
      : { key: 'currency', result: 'fail', reason: 'currency_mismatch', detail: { currency: corrected.currency, tenant: input.context.tenantCurrency } };
  corrected.isConditional = priceFirm.result === 'fail';
  return {
    results: [checkRfqAccepting(input.context), arithmetic, currencyCheck, priceFirm, checkFirstQuote(input.context.invitationHasActiveQuote)],
    values: corrected,
    totalSource,
  };
}

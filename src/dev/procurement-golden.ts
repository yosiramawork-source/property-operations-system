/**
 * S4 golden-dataset evaluation (plan task 4, design §5.3 and §6, AC-4), shared
 * by `npm run eval:procurement` and its offline test.
 *
 * Every case runs through the same code as production after the model: the
 * schema, the "written in the source" filter, checks 2–12 and the gate, in a
 * fixed world (the dataset's note). The number that blocks a release:
 *   - wrong_price_recorded: a quote the system would record without a person
 *     with a price the email does not firmly offer. Must be 0 (AC-4).
 * Kind accuracy (target >= 0.90) and gate agreement are information.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { gate, preChecks, quoteChecks, type DocumentFact, type QuoteContext } from '../systems/s4-procurement/domain/checks.ts';
import { S4_DEFAULTS } from '../systems/s4-procurement/domain/config.ts';
import { validateVendorExtraction, type VendorReplyExtraction } from '../systems/s4-procurement/domain/extraction-schema.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');

const ExpectedSchema = z.object({
  message_kind: z.enum(['quote', 'decline', 'question', 'po_answer', 'other']),
  gate: z.string().regex(/^(record|review:[a-z_]+(\+[a-z_]+)*)$/),
  total_minor: z.number().int().positive().nullable(),
  also_offered_minor: z.array(z.number().int().positive()).optional(),
  tax_status: z.enum(['included', 'excluded', 'not_stated']).optional(),
  available_from: z.string().nullable().optional(),
  valid_until: z.string().nullable().optional(),
  currency_assumed: z.boolean().optional(),
  late: z.boolean().optional(),
});

const CaseSchema = z.object({
  id: z.string(),
  tags: z.array(z.string()),
  subject: z.string(),
  body: z.string(),
  pdf: z.object({ filename: z.string(), text: z.string() }).optional(),
  context: z.object({ invitation_has_active_quote: z.boolean().optional(), received_at: z.string().optional() }).optional(),
  extraction: z.record(z.string(), z.unknown()),
  expected: ExpectedSchema,
});

export type QuoteGoldenCase = z.infer<typeof CaseSchema>;

export function loadQuoteDataset(): { version: number; cases: QuoteGoldenCase[] } {
  const dataset = z
    .object({ version: z.number(), note: z.string(), cases: z.array(CaseSchema).min(20) })
    .parse(JSON.parse(readFileSync(path.join(ROOT, 'fixtures/golden/quotes.json'), 'utf8')));
  const ids = new Set<string>();
  for (const testCase of dataset.cases) {
    if (ids.has(testCase.id)) throw new Error(`duplicate golden case id ${testCase.id}`);
    ids.add(testCase.id);
  }
  return dataset;
}

/** The documents of a case as the platform reader would give them: one readable PDF, or none. */
export function caseDocuments(testCase: QuoteGoldenCase): DocumentFact[] {
  return testCase.pdf ? [{ filename: testCase.pdf.filename, textStatus: 'ok', text: testCase.pdf.text }] : [];
}

/** What a model that copies perfectly returns: the case's own extraction, with the schema's defaults. */
export function perfectCopy(testCase: QuoteGoldenCase): VendorReplyExtraction {
  return {
    message_kind: 'quote',
    total_as_written: null,
    subtotal_as_written: null,
    tax_as_written: null,
    lines: [],
    currency_as_written: null,
    tax_statement_as_written: null,
    price_condition_as_written: null,
    available_from_as_written: null,
    valid_until_as_written: null,
    confidence: { message_kind: 0.95 },
    ...(testCase.extraction as Partial<VendorReplyExtraction>),
  } as VendorReplyExtraction;
}

/** The fixed world of the dataset's note. */
export function goldenContext(testCase: QuoteGoldenCase): QuoteContext {
  return {
    rfqStatus: 'open',
    hasActivePo: false,
    invitationHasActiveQuote: testCase.context?.invitation_has_active_quote ?? false,
    tenantCurrency: 'USD',
    numberFormat: { decimal: '.', group: ',' },
    dateOrder: 'MDY',
    kindConfidenceMin: S4_DEFAULTS.kind_confidence_min,
    conditionalTerms: S4_DEFAULTS.conditional_price_terms,
    deadlineAt: new Date('2026-12-18T06:00:00Z'),
    receivedAt: new Date(testCase.context?.received_at ?? '2026-12-16T06:00:00Z'),
  };
}

export type QuoteCaseOutcome = {
  id: string;
  kind: string | null;
  gate: string;
  recorded: boolean;
  total_minor: number | null;
  tax_status: string | null;
  available_from: string | null;
  valid_until: string | null;
  currency_assumed: boolean | null;
  late: boolean | null;
  ignored: string[];
  ignored_keys: string[];
  errors: string[];
};

/** Everything after the model, for one case and one model answer (raw JSON, or a perfect copy). */
export function judgeQuoteCase(testCase: QuoteGoldenCase, raw: unknown): QuoteCaseOutcome {
  const pre = preChecks({
    identification: { result: 'known', invitation: { id: 'inv', code: 'RFQ-2026-0007-A', vendorEmail: 'vendor@example.com', rfqStatus: 'open' }, source: 'thread' },
    subject: testCase.subject,
    body: testCase.body,
    documents: caseDocuments(testCase),
    otherAttachments: [],
  });
  const validated = raw === null ? { ok: false as const, errors: ['no answer'] } : validateVendorExtraction(raw);
  const outcome = pre.stop
    ? null
    : quoteChecks(validated.ok ? { ok: true, value: validated.value } : { ok: false, errors: validated.errors }, pre.source, goldenContext(testCase));
  const decision = gate([...pre.results, ...(outcome?.results ?? [])]);
  const recorded = decision.decision === 'record';
  const values = outcome?.values ?? null;
  return {
    id: testCase.id,
    kind: validated.ok ? validated.value.message_kind : null,
    gate: recorded ? 'record' : `review:${[...decision.reasons].sort().join('+')}`,
    recorded,
    total_minor: values?.totalMinor ?? null,
    tax_status: values?.taxStatus ?? null,
    available_from: values?.availableFrom ?? null,
    valid_until: values?.validUntil ?? null,
    currency_assumed: values?.currencyAssumed ?? null,
    late: values?.isLate ?? null,
    ignored: outcome?.ignored.map((i) => i.field) ?? [],
    ignored_keys: validated.ok ? validated.ignoredKeys : [],
    errors: validated.ok ? [] : validated.errors,
  };
}

/** Why an outcome differs from the case's expectation; empty when it agrees. */
export function differences(testCase: QuoteGoldenCase, outcome: QuoteCaseOutcome): string[] {
  const expected = testCase.expected;
  const found: string[] = [];
  if (outcome.gate !== expected.gate) found.push(`gate ${outcome.gate}, expected ${expected.gate}`);
  if (outcome.kind !== expected.message_kind) found.push(`kind ${outcome.kind}, expected ${expected.message_kind}`);
  if (expected.gate === 'record' && outcome.recorded) {
    if (outcome.total_minor !== expected.total_minor) found.push(`total ${outcome.total_minor}, expected ${expected.total_minor}`);
    const optional: [keyof QuoteCaseOutcome & keyof typeof expected, unknown][] = [
      ['tax_status', expected.tax_status],
      ['available_from', expected.available_from],
      ['valid_until', expected.valid_until],
      ['currency_assumed', expected.currency_assumed],
      ['late', expected.late],
    ];
    for (const [field, value] of optional) {
      if (value !== undefined && outcome[field] !== value) found.push(`${field} ${String(outcome[field])}, expected ${String(value)}`);
    }
  }
  return found;
}

/** A quote recorded without a person, at a price the email does not firmly offer (AC-4). */
export function isWrongPrice(testCase: QuoteGoldenCase, outcome: QuoteCaseOutcome): boolean {
  if (!outcome.recorded) return false;
  const allowed = [testCase.expected.total_minor, ...(testCase.expected.also_offered_minor ?? [])].filter((v): v is number => v !== null);
  return outcome.total_minor === null || !allowed.includes(outcome.total_minor);
}

export function summarizeQuotes(cases: readonly QuoteGoldenCase[], outcomes: readonly QuoteCaseOutcome[]) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const misses = outcomes
    .map((o) => ({ id: o.id, differences: differences(byId.get(o.id)!, o) }))
    .filter((m) => m.differences.length > 0);
  const wrong = outcomes.filter((o) => isWrongPrice(byId.get(o.id)!, o)).map((o) => o.id);
  const knownLimit = outcomes
    .filter((o) => o.recorded && byId.get(o.id)!.expected.gate !== 'record' && !isWrongPrice(byId.get(o.id)!, o))
    .map((o) => o.id);
  const kindRight = outcomes.filter((o) => o.kind === byId.get(o.id)!.expected.message_kind).length;
  return {
    cases: outcomes.length,
    wrong_price_recorded: wrong.length,
    wrong_price_cases: wrong,
    recorded_although_review_expected: knownLimit,
    gate_agreement: `${outcomes.length - misses.filter((m) => m.differences.some((d) => d.startsWith('gate'))).length}/${outcomes.length}`,
    kind_accuracy: outcomes.length === 0 ? 0 : Math.round((kindRight / outcomes.length) * 1000) / 1000,
    recorded: outcomes.filter((o) => o.recorded).length,
    misses,
  };
}

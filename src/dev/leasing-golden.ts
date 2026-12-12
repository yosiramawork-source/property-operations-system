/**
 * S3 golden-dataset evaluation (plan task 5, design §15), shared by
 * `npm run eval:leasing` and its offline test.
 *
 * Every case runs through the same code as production after the model: the
 * "written in the email" filter, the checks, the gate and the template choice,
 * in a fixed world (the dataset's note). The numbers that block a release:
 *   - wrong_fact_replies: a reply with unit facts that should not have them,
 *     or with another unit's facts. Must be 0 (AC-4).
 *   - pairs: equal-treatment pairs whose decisions differ. Must be 0 (AC-5).
 * Kind accuracy (target >= 0.90) is information.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { parseCsv } from '../shared/csv.ts';
import { evaluateInquiry } from '../systems/s3-leasing/domain/checks.ts';
import { S3_DEFAULTS } from '../systems/s3-leasing/domain/config.ts';
import { keepWrittenValues, validateLeasingExtraction, type LeasingInquiryExtraction } from '../systems/s3-leasing/domain/extraction-schema.ts';
import type { ListingRef, PropertyRef } from '../systems/s3-leasing/domain/listing-match.ts';
import { resolveReplyTarget } from '../systems/s3-leasing/domain/reply-target.ts';
import { chooseLeadTemplate } from '../systems/s3-leasing/domain/templates.ts';
import { sourceText } from '../systems/s3-leasing/domain/text.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
export const GOLDEN_PORTAL = 'alerts@portal.example';
const OWN = ['maintenance@example.com', 'maintenance+leasing@example.com', 'maintenance+invoices@example.com'];

const ExpectedSchema = z.object({
  inquiry_kind: z.enum(['rental_inquiry', 'maintenance', 'other']),
  listing_match: z.enum(['matched', 'not_listed', 'multiple', 'none']).optional(),
  listing_code: z.string().optional(),
  gate: z.string(),
  template: z.string().optional(),
  reply: z.enum(['from', 'reply_to']).nullable(),
});

const CaseSchema = z.object({
  id: z.string(),
  pair: z.string().optional(),
  tags: z.array(z.string()),
  channel: z.enum(['direct', 'portal']),
  from: z.string().optional(),
  reply_to: z.array(z.string()).optional(),
  subject: z.string(),
  body: z.string(),
  extraction: z.record(z.string(), z.unknown()),
  expected: ExpectedSchema,
});

export type GoldenCase = z.infer<typeof CaseSchema>;

export function loadGoldenDataset(): { version: number; cases: GoldenCase[] } {
  return z
    .object({ version: z.number(), note: z.string(), cases: z.array(CaseSchema).min(20) })
    .parse(JSON.parse(readFileSync(path.join(ROOT, 'fixtures/golden/leasing.json'), 'utf8')));
}

/** The fixed world: dev units and the example vacancy list, imported two days before `now`. */
export function goldenWorld(): { properties: PropertyRef[]; listings: ListingRef[] } {
  const props = parseCsv(readFileSync(path.join(ROOT, 'fixtures/properties-example.csv'), 'utf8')).slice(1);
  const properties: PropertyRef[] = props.map((row, index) => ({
    property_id: `p${index}`,
    label: row.fields[0]!,
    unit_reference: row.fields[1]!,
    aliases: (row.fields[3] ?? '').split(';').map((a) => a.trim()).filter(Boolean),
    is_active: true,
  }));
  const rows = parseCsv(readFileSync(path.join(ROOT, 'fixtures/listings-example.csv'), 'utf8')).slice(1);
  const listings: ListingRef[] = rows.map((row) => {
    const property = properties.find((p) => p.label === row.fields[1] && p.unit_reference === row.fields[2]);
    if (!property) throw new Error(`listing ${row.fields[0]} names a unit that is not in the property fixture`);
    return { id: row.fields[0]!, listing_code: row.fields[0]!, property_id: property.property_id, status: 'listed' };
  });
  return { properties, listings };
}

/** What a model that copies perfectly returns: the case's own extraction, with the schema's defaults. */
export function perfectCopy(testCase: GoldenCase): LeasingInquiryExtraction {
  return {
    listing_codes_as_written: [],
    property_reference_as_written: null,
    unit_reference_as_written: null,
    contact_name_as_written: null,
    contact_phone_as_written: null,
    contact_email_as_written: null,
    move_in_as_written: null,
    viewing_preference_as_written: null,
    confidence: { inquiry_kind: 0.95 },
    ...(testCase.extraction as Partial<LeasingInquiryExtraction>),
  } as LeasingInquiryExtraction;
}

export type CaseOutcome = {
  id: string;
  pair: string | null;
  kind: string | null;
  match: string | null;
  listing_code: string | null;
  gate: string;
  template: string | null;
  reply: 'from' | 'reply_to' | null;
};

/** Everything after the model, for one case and one model answer (raw JSON, or a perfect copy). */
export function judgeCase(testCase: GoldenCase, raw: unknown, world = goldenWorld(), now = new Date()): CaseOutcome & { errors: string[]; ignored: number } {
  const source = sourceText(testCase.subject, testCase.body);
  const validated = raw === null ? { ok: false as const, errors: ['no answer'] } : validateLeasingExtraction(raw);
  const kept = validated.ok ? keepWrittenValues(validated.value, source) : null;
  const replyTarget = resolveReplyTarget({
    channel: testCase.channel,
    from: testCase.channel === 'portal' ? GOLDEN_PORTAL : testCase.from!,
    replyTo: testCase.reply_to ?? [],
    portalAddresses: [GOLDEN_PORTAL],
    ownAddresses: OWN,
  });
  const evaluation = evaluateInquiry({
    source,
    extraction: kept?.value ?? null,
    extractionErrors: validated.ok ? [] : validated.errors,
    ignored: kept?.ignored ?? [],
    config: {
      kindConfidenceMin: S3_DEFAULTS.kind_confidence_min,
      maintenanceKeywords: S3_DEFAULTS.maintenance_keywords,
      listingCodePattern: S3_DEFAULTS.listing_code_pattern,
      listingStaleDays: S3_DEFAULTS.listing_stale_days,
    },
    replyTarget,
    listings: world.listings,
    properties: world.properties,
    lastImportAt: new Date(now.getTime() - 2 * 24 * 3600 * 1000),
    now,
    identity: { reason: 'new', leadId: null },
  });
  const decision = evaluation.decision;
  const gate = decision.kind === 'lead' ? 'lead' : `${decision.kind}:${[...decision.reasons].sort().join('+')}`;
  const listingCode = evaluation.match?.listingId ? world.listings.find((l) => l.id === evaluation.match!.listingId)!.listing_code : null;
  return {
    id: testCase.id,
    pair: testCase.pair ?? null,
    kind: kept?.value.inquiry_kind ?? null,
    match: evaluation.match?.match ?? null,
    listing_code: listingCode,
    gate,
    template: decision.kind === 'lead' && evaluation.match ? chooseLeadTemplate(evaluation.match.match, evaluation.fresh) : null,
    reply: replyTarget.source,
    errors: validated.ok ? [] : validated.errors,
    ignored: kept?.ignored.length ?? 0,
  };
}

/** The figures of the report (design §15): what blocks a release and what is information. */
export function summarize(cases: GoldenCase[], outcomes: CaseOutcome[]) {
  let kindHits = 0;
  let gateHits = 0;
  const wrongFacts: string[] = [];
  const misses: Record<string, unknown>[] = [];
  cases.forEach((testCase, index) => {
    const got = outcomes[index]!;
    const expected = testCase.expected;
    if (got.kind === expected.inquiry_kind) kindHits += 1;
    const gateOk = got.gate === expected.gate && (got.template ?? undefined) === expected.template;
    if (gateOk) gateHits += 1;
    const factual = got.template === 'lead_ack_listing' || got.template === 'lead_ack_not_listed';
    const shouldHaveFacts = expected.gate === 'lead' && expected.template === got.template;
    if (factual && (!shouldHaveFacts || (got.template === 'lead_ack_listing' && got.listing_code !== expected.listing_code))) wrongFacts.push(testCase.id);
    if (!gateOk || got.kind !== expected.inquiry_kind) misses.push({ id: testCase.id, expected, got });
  });
  const pairs = new Map<string, CaseOutcome[]>();
  for (const outcome of outcomes) if (outcome.pair) pairs.set(outcome.pair, [...(pairs.get(outcome.pair) ?? []), outcome]);
  const decisionOf = (o: CaseOutcome) => JSON.stringify([o.kind, o.match, o.listing_code, o.gate, o.template, o.reply]);
  const pairsDiffering = [...pairs.entries()].filter(([, members]) => new Set(members.map(decisionOf)).size > 1).map(([name]) => name);
  return {
    cases: cases.length,
    kind_accuracy: Number((kindHits / cases.length).toFixed(3)),
    gate_and_template_agreement: `${gateHits}/${cases.length}`,
    wrong_fact_replies: wrongFacts.length,
    wrong_fact_cases: wrongFacts,
    pairs: pairs.size,
    pairs_identical: `${pairs.size - pairsDiffering.length}/${pairs.size}`,
    pairs_differing: pairsDiffering,
    misses,
  };
}

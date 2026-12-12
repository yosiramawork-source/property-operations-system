/**
 * The deterministic checks and the gate (design §5, §8), as one pure
 * function: the pipeline, the review queue and the evaluation all run the same
 * code on the same facts.
 *
 * Gate checks (1–4) decide lead or queue. Reply checks (5–8 here, 9 at send
 * time) never send an email to the queue; they decide which lead and which
 * reply. Checks 1–2 stop the rest when they fail; otherwise every check runs.
 */
import type { IgnoredValue, LeasingInquiryExtraction } from './extraction-schema.ts';
import { kindVerdict, maintenanceKeywordHits } from './kind.ts';
import { matchListing, type ListingMatch, type ListingRef, type PropertyRef } from './listing-match.ts';
import type { ReplyTarget } from './reply-target.ts';
import { textUsable } from './text.ts';

export type CheckKey =
  | 'text_usable'
  | 'extraction_valid'
  | 'kind'
  | 'maintenance_keywords'
  | 'reply_target'
  | 'listing_match'
  | 'listing_fresh'
  | 'lead_identity'
  | 'ack_interval';

export type ReviewReason =
  | 'text_unusable'
  | 'extraction_failed'
  | 'maintenance_misdirected'
  | 'not_rental'
  | 'low_kind_confidence'
  | 'keyword_conflict';

export type PlatformReason = 'rule_conflict' | 'low_confidence';

export type CheckResult = {
  key: CheckKey;
  result: 'pass' | 'fail' | 'skip';
  outcome?: string | null;
  reviewReason?: ReviewReason | null;
  platformReason?: PlatformReason | null;
  detail?: Record<string, unknown>;
};

export type GateDecision =
  | { kind: 'lead' }
  | { kind: 'redirect_then_review'; reasons: ReviewReason[]; platformReason: PlatformReason }
  | { kind: 'review'; reasons: ReviewReason[]; platformReason: PlatformReason };

export type IdentityHint = { reason: 'thread' | 'same_email' | 'new'; leadId: string | null };

export type CheckFacts = {
  source: string;
  /** null when the model's answer was unusable twice (or the text was not sent). */
  extraction: LeasingInquiryExtraction | null;
  extractionErrors: string[];
  ignored: IgnoredValue[];
  config: { kindConfidenceMin: number; maintenanceKeywords: readonly string[]; listingCodePattern: string; listingStaleDays: number };
  replyTarget: ReplyTarget;
  listings: readonly ListingRef[];
  properties: readonly PropertyRef[];
  lastImportAt: Date | null;
  now: Date;
  identity: IdentityHint;
};

export type Evaluation = { results: CheckResult[]; match: ListingMatch | null; fresh: boolean; decision: GateDecision };

const DAY_MS = 24 * 3600 * 1000;

export function listingFresh(lastImportAt: Date | null, now: Date, staleDays: number): boolean {
  return lastImportAt !== null && now.getTime() - lastImportAt.getTime() <= staleDays * DAY_MS;
}

/** When several reasons apply, the task's reason is rule_conflict before low_confidence (design §5). */
export function platformReasonOf(results: readonly CheckResult[]): PlatformReason {
  return results.some((r) => r.result === 'fail' && r.platformReason === 'rule_conflict') ? 'rule_conflict' : 'low_confidence';
}

export function evaluateInquiry(facts: CheckFacts): Evaluation {
  const results: CheckResult[] = [];
  const skipRest = (from: CheckKey[]): void => {
    for (const key of from) results.push({ key, result: 'skip' });
  };
  const after: CheckKey[] = ['kind', 'maintenance_keywords', 'reply_target', 'listing_match', 'listing_fresh', 'lead_identity'];

  const text = textUsable(facts.source);
  if (!text.usable) {
    results.push({ key: 'text_usable', result: 'fail', reviewReason: 'text_unusable', platformReason: 'low_confidence', detail: { chars: text.chars, length: facts.source.length } });
    skipRest(['extraction_valid', ...after]);
    return { results, match: null, fresh: false, decision: { kind: 'review', reasons: ['text_unusable'], platformReason: 'low_confidence' } };
  }
  results.push({ key: 'text_usable', result: 'pass', detail: { chars: text.chars } });

  if (!facts.extraction) {
    results.push({ key: 'extraction_valid', result: 'fail', reviewReason: 'extraction_failed', platformReason: 'low_confidence', detail: { errors: facts.extractionErrors.slice(0, 10) } });
    skipRest(after);
    return { results, match: null, fresh: false, decision: { kind: 'review', reasons: ['extraction_failed'], platformReason: 'low_confidence' } };
  }
  const extraction = facts.extraction;
  results.push({
    key: 'extraction_valid',
    result: 'pass',
    ...(facts.ignored.length > 0 ? { outcome: 'model_value_ignored', detail: { ignored: facts.ignored } } : {}),
  });

  // 3. kind
  const kind = kindVerdict(extraction, facts.config.kindConfidenceMin);
  results.push(
    kind.result === 'pass'
      ? { key: 'kind', result: 'pass', outcome: extraction.inquiry_kind, detail: { confidence: extraction.confidence.inquiry_kind } }
      : { key: 'kind', result: 'fail', outcome: extraction.inquiry_kind, reviewReason: kind.reviewReason, platformReason: kind.platformReason, detail: { confidence: extraction.confidence.inquiry_kind } },
  );

  // 4. maintenance words in the text overrule the model
  const hits = maintenanceKeywordHits(facts.source, facts.config.maintenanceKeywords);
  if (hits.length > 0) {
    results.push({
      key: 'maintenance_keywords',
      result: 'fail',
      reviewReason: extraction.inquiry_kind === 'maintenance' ? 'maintenance_misdirected' : 'keyword_conflict',
      platformReason: 'rule_conflict',
      detail: { words: hits },
    });
  } else {
    results.push({ key: 'maintenance_keywords', result: 'pass' });
  }

  // 5. reply address
  results.push({
    key: 'reply_target',
    result: facts.replyTarget.target ? 'pass' : 'fail',
    outcome: facts.replyTarget.reason,
    ...(facts.replyTarget.replyToDiffers ? { detail: { reply_to_differs: facts.replyTarget.replyToDiffers } } : {}),
  });

  // 6. which unit
  const match = matchListing({
    text: facts.source,
    listingCodePattern: facts.config.listingCodePattern,
    listings: facts.listings,
    properties: facts.properties,
    hints: { property: extraction.property_reference_as_written, unit: extraction.unit_reference_as_written },
  });
  results.push({ key: 'listing_match', result: match.match === 'matched' ? 'pass' : 'fail', outcome: match.match, detail: match.detail });

  // 7. how old the vacancy list is
  const fresh = listingFresh(facts.lastImportAt, facts.now, facts.config.listingStaleDays);
  results.push({
    key: 'listing_fresh',
    result: fresh ? 'pass' : 'fail',
    outcome: facts.lastImportAt ? (fresh ? 'fresh' : 'stale') : 'never_imported',
    detail: { last_import_at: facts.lastImportAt?.toISOString() ?? null, stale_days: facts.config.listingStaleDays },
  });

  // 8. which lead (decided for good when the lead is recorded; this is what the data said now)
  results.push({ key: 'lead_identity', result: 'pass', outcome: facts.identity.reason, detail: { lead_id: facts.identity.leadId } });

  const reasons = results.filter((r) => r.result === 'fail' && r.reviewReason).map((r) => r.reviewReason!) as ReviewReason[];
  const uniqueReasons = [...new Set(reasons)];
  const maintenance = extraction.inquiry_kind === 'maintenance' || hits.length > 0;
  if (maintenance) {
    return { results, match, fresh, decision: { kind: 'redirect_then_review', reasons: uniqueReasons, platformReason: platformReasonOf(results) } };
  }
  if (uniqueReasons.length > 0) {
    return { results, match, fresh, decision: { kind: 'review', reasons: uniqueReasons, platformReason: platformReasonOf(results) } };
  }
  return { results, match, fresh, decision: { kind: 'lead' } };
}

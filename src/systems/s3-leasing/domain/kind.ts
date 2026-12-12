/**
 * Is this a rental enquiry? (design §5, checks 3 and 4). The model's kind and
 * confidence, plus a word list in configuration that can overrule the model
 * (context/design.md §6 rule 5): a tenant writing "the heater in my unit is
 * broken" must not be answered like a prospect, even if the model says so.
 */
import type { LeasingInquiryExtraction } from './extraction-schema.ts';
import { containsPhrase, norm } from './text.ts';

/** The configured maintenance words found as whole words in the text, case-insensitive. */
export function maintenanceKeywordHits(text: string, keywords: readonly string[]): string[] {
  const normalized = norm(text);
  return [...new Set(keywords.filter((keyword) => containsPhrase(normalized, norm(keyword))))];
}

export type KindVerdict =
  | { result: 'pass' }
  | { result: 'fail'; reviewReason: 'maintenance_misdirected' | 'not_rental' | 'low_kind_confidence'; platformReason: 'rule_conflict' | 'low_confidence' };

export function kindVerdict(extraction: Pick<LeasingInquiryExtraction, 'inquiry_kind' | 'confidence'>, minConfidence: number): KindVerdict {
  if (extraction.inquiry_kind === 'maintenance') return { result: 'fail', reviewReason: 'maintenance_misdirected', platformReason: 'rule_conflict' };
  if (extraction.inquiry_kind === 'other') return { result: 'fail', reviewReason: 'not_rental', platformReason: 'rule_conflict' };
  if (extraction.confidence.inquiry_kind < minConfidence) return { result: 'fail', reviewReason: 'low_kind_confidence', platformReason: 'low_confidence' };
  return { result: 'pass' };
}

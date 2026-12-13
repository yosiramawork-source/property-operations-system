/**
 * Comparing, choosing and approving (design §10.1–§10.3, rules §1). The system
 * never chooses or suggests a vendor; it only says when prices can be compared
 * directly, and which choices need a written reason or a second person.
 */
import type { TaxStatus } from './checks.ts';

/** One active quote as the comparison table shows it. */
export type ComparableQuote = {
  quoteId: string;
  invitationId: string;
  totalMinor: number;
  taxStatus: TaxStatus;
  isConditional: boolean;
  validUntil: string | null;
};

export type NotComparableReason = 'fewer_than_two' | 'tax_not_comparable' | 'conditional' | 'tie';

/**
 * "Clearly cheapest" (design §10.1): at least two active quotes, all tax
 * included, none conditional, and exactly one with the lowest total. Otherwise
 * the page says the prices cannot be compared directly, and why (rules §2.7).
 */
export function clearlyCheapest(quotes: readonly ComparableQuote[]): { quoteId: string } | { quoteId: null; reasons: NotComparableReason[] } {
  const reasons: NotComparableReason[] = [];
  if (quotes.length < 2) reasons.push('fewer_than_two');
  if (quotes.some((q) => q.taxStatus !== 'included')) reasons.push('tax_not_comparable');
  if (quotes.some((q) => q.isConditional)) reasons.push('conditional');
  if (reasons.length === 0) {
    const lowest = Math.min(...quotes.map((q) => q.totalMinor));
    const cheapest = quotes.filter((q) => q.totalMinor === lowest);
    if (cheapest.length === 1) return { quoteId: cheapest[0]!.quoteId };
    reasons.push('tie');
  }
  return { quoteId: null, reasons };
}

export type ReasonRequired =
  | 'not_clearly_cheapest'
  | 'no_clearly_cheapest'
  | 'fewer_than_two_quotes'
  | 'amount_differs'
  | 'conditional'
  | 'expired'
  | 'vendor_told_closed';

/** Why a written selection reason is required (design §10.2); empty when it is not. */
export function selectionReasonRequired(input: {
  chosen: ComparableQuote;
  activeQuotes: readonly ComparableQuote[];
  amountMinor: number;
  today: string;
  vendorToldClosed: boolean;
}): ReasonRequired[] {
  const reasons: ReasonRequired[] = [];
  const cheapest = clearlyCheapest(input.activeQuotes);
  if (cheapest.quoteId === null) reasons.push('no_clearly_cheapest');
  else if (cheapest.quoteId !== input.chosen.quoteId) reasons.push('not_clearly_cheapest');
  if (input.activeQuotes.length < 2) reasons.push('fewer_than_two_quotes');
  if (input.amountMinor !== input.chosen.totalMinor) reasons.push('amount_differs');
  if (input.chosen.isConditional) reasons.push('conditional');
  if (input.chosen.validUntil !== null && input.chosen.validUntil < input.today) reasons.push('expired');
  if (input.vendorToldClosed) reasons.push('vendor_told_closed');
  return reasons;
}

/**
 * The version of the quote list a person saw when choosing (design §10.2): a
 * new or replaced quote in between changes it, and the choice is refused.
 */
export function quoteListVersion(quotes: readonly { quoteId: string; status: string }[]): string {
  return quotes
    .map((q) => `${q.quoteId}:${q.status}`)
    .sort()
    .join('|');
}

export type Approver = { tokenId: string; actorId: string; role: 'admin' | 'coordinator' | 'property_manager'; label: string };

export type ApprovalRefusal =
  | 'bootstrap_token'
  | 'role_cannot_approve'
  | 'above_limit_needs_admin'
  | 'above_limit_needs_second_person';

/**
 * Who may approve (design §10.3, rules §1.4, §1.6). Up to the limit a
 * coordinator or an admin, the selector included. Above it, an admin whose
 * token **and** label differ from the selector's. Never the bootstrap token.
 */
export function approvalRefusal(input: {
  amountMinor: number;
  limitMinor: number;
  approver: Approver;
  selector: { tokenId: string; label: string };
}): ApprovalRefusal | null {
  if (input.approver.actorId === 'bootstrap' || input.approver.tokenId === 'env') return 'bootstrap_token';
  if (input.approver.role !== 'admin' && input.approver.role !== 'coordinator') return 'role_cannot_approve';
  if (input.amountMinor <= input.limitMinor) return null;
  if (input.approver.role !== 'admin') return 'above_limit_needs_admin';
  const sameLabel = input.approver.label.trim().toLowerCase() === input.selector.label.trim().toLowerCase();
  if (input.approver.tokenId === input.selector.tokenId || sameLabel) return 'above_limit_needs_second_person';
  return null;
}

/** Choosing a vendor needs a named person with a deciding role (rules §1.6). */
export function selectionRefusal(actor: { tokenId: string; actorId: string; role: string }): 'bootstrap_token' | 'role_cannot_select' | null {
  if (actor.actorId === 'bootstrap' || actor.tokenId === 'env') return 'bootstrap_token';
  if (actor.role !== 'admin' && actor.role !== 'coordinator') return 'role_cannot_select';
  return null;
}

/** The label part of an `actorId` such as `Sari (tok_…)`. */
export function labelOf(actorId: string): string {
  const match = actorId.match(/^(.*) \([^)]*\)$/);
  return (match ? match[1]! : actorId).trim();
}

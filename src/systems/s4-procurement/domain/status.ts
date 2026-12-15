/**
 * The four domain statuses of design §1 and their allowed moves. A move that
 * is not listed is refused in code; the most important guards (one active PO,
 * two people) are also database constraints.
 */

export type RfqStatus = 'draft' | 'open' | 'completed' | 'cancelled';
export type InvitationStatus = 'draft' | 'sent' | 'undeliverable' | 'quoted' | 'declined';
export type MessageStatus = 'received' | 'needs_review' | 'recorded' | 'handled' | 'dismissed';
export type PoStatus = 'pending_approval' | 'approved' | 'sent' | 'accepted' | 'refused' | 'cancelled';

const RFQ: Record<RfqStatus, readonly RfqStatus[]> = {
  draft: ['open', 'cancelled'],
  open: ['completed', 'cancelled'],
  // Only when the accepted PO is cancelled (design §1.1).
  completed: ['open'],
  cancelled: [],
};

const INVITATION: Record<InvitationStatus, readonly InvitationStatus[]> = {
  draft: ['sent', 'undeliverable'],
  // `undeliverable` also after a bounce (ADR-0019). A vendor who answers anyway, for
  // example from another address, is then reachable after all.
  sent: ['quoted', 'declined', 'undeliverable'],
  undeliverable: ['quoted', 'declined'],
  quoted: ['declined'],
  declined: ['quoted'],
};

const MESSAGE: Record<MessageStatus, readonly MessageStatus[]> = {
  received: ['needs_review', 'recorded', 'handled', 'dismissed'],
  needs_review: ['recorded', 'handled', 'dismissed'],
  recorded: [],
  handled: [],
  dismissed: [],
};

const PO: Record<PoStatus, readonly PoStatus[]> = {
  pending_approval: ['approved', 'cancelled'],
  approved: ['sent', 'cancelled'],
  sent: ['accepted', 'refused', 'cancelled'],
  accepted: ['cancelled'],
  refused: [],
  cancelled: [],
};

export const canMoveRfq = (from: RfqStatus, to: RfqStatus): boolean => RFQ[from].includes(to);
export const canMoveInvitation = (from: InvitationStatus, to: InvitationStatus): boolean => INVITATION[from].includes(to);
export const canMoveMessage = (from: MessageStatus, to: MessageStatus): boolean => MESSAGE[from].includes(to);
export const canMovePo = (from: PoStatus, to: PoStatus): boolean => PO[from].includes(to);

/** An active PO holds the work order (design §1.4). */
export const ACTIVE_PO: readonly PoStatus[] = ['pending_approval', 'approved', 'sent', 'accepted'];
export const isActivePo = (status: string): boolean => (ACTIVE_PO as readonly string[]).includes(status);

/** "Past deadline" is computed, never stored (design §1.1, S4-A3). */
export function isPastDeadline(rfq: { status: string; deadline_at: Date | null }, now: Date): boolean {
  return rfq.status === 'open' && rfq.deadline_at !== null && rfq.deadline_at.getTime() <= now.getTime();
}

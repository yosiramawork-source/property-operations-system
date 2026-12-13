/**
 * Which invitation a vendor email belongs to (design §5.2), decided by code
 * before the model is called. Two clues are looked for first: the thread (our
 * Message-ID in In-Reply-To or References) and a code in the subject or text.
 * Only "known" lets a quote be recorded without a person: the address alone is
 * never enough, because one vendor can be invited to several requests (rules
 * §3.1, §3.3).
 */

/** An invitation as identification needs it. */
export type InvitationRef = { id: string; code: string; vendorEmail: string; rfqStatus: string };

export type IdentifyInput = {
  fromAddress: string;
  /** Invitations our sent emails in the thread belong to (a PO email counts for its invitation). */
  threadInvitations: InvitationRef[];
  /** Invitations named by a code in the subject or text (an RFQ-…-X code, or a PO code). */
  codeInvitations: InvitationRef[];
  /** Codes found that point to nothing of this tenant: shown to staff, never matched by likeness. */
  unknownCodes: string[];
  /** Invitations of open requests sent to the sender's address. */
  addressInvitations: InvitationRef[];
};

export type IdentifyReason = 'unknown_sender' | 'sender_mismatch' | 'reference_conflict' | 'address_only';

export type Identification =
  | { result: 'known'; invitation: InvitationRef; source: 'thread' | 'code' }
  | {
      result: 'review';
      reason: IdentifyReason;
      /** The invitation proposed to staff, when exactly one fits. */
      proposed: InvitationRef | null;
      source: 'thread' | 'code' | 'address' | null;
      candidates: string[];
    };

function distinct(invitations: InvitationRef[]): InvitationRef[] {
  const seen = new Map<string, InvitationRef>();
  for (const invitation of invitations) if (!seen.has(invitation.id)) seen.set(invitation.id, invitation);
  return [...seen.values()];
}

const sameAddress = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Every row of the design §5.2 table, in order. */
export function identifyVendor(input: IdentifyInput): Identification {
  const thread = distinct(input.threadInvitations);
  const codes = distinct(input.codeInvitations);
  const conflict = (candidates: InvitationRef[]): Identification => ({
    result: 'review',
    reason: 'reference_conflict',
    proposed: null,
    source: null,
    candidates: candidates.map((c) => c.code),
  });

  if (thread.length > 1) return conflict(thread);
  if (thread.length === 1) {
    const invitation = thread[0]!;
    if (codes.some((code) => code.id !== invitation.id)) return conflict([invitation, ...codes]);
    if (sameAddress(input.fromAddress, invitation.vendorEmail)) return { result: 'known', invitation, source: 'thread' };
    return { result: 'review', reason: 'sender_mismatch', proposed: invitation, source: 'thread', candidates: [invitation.code] };
  }
  if (codes.length > 1) return conflict(codes);
  if (codes.length === 1) {
    const invitation = codes[0]!;
    if (sameAddress(input.fromAddress, invitation.vendorEmail)) return { result: 'known', invitation, source: 'code' };
    return { result: 'review', reason: 'sender_mismatch', proposed: invitation, source: 'code', candidates: [invitation.code] };
  }
  const byAddress = distinct(input.addressInvitations.filter((i) => i.rfqStatus === 'open' && sameAddress(input.fromAddress, i.vendorEmail)));
  if (byAddress.length > 0) {
    return {
      result: 'review',
      reason: 'address_only',
      proposed: byAddress.length === 1 ? byAddress[0]! : null,
      source: byAddress.length === 1 ? 'address' : null,
      candidates: byAddress.map((i) => i.code),
    };
  }
  return { result: 'review', reason: 'unknown_sender', proposed: null, source: null, candidates: [] };
}

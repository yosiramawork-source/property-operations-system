/**
 * Where a reply may go (design §3.2, AC-3, rules §3.2–3.3). The only
 * addresses the system ever writes to on its own are the original sender of a
 * direct email, or the single Reply-To of a registered portal. Never an
 * address that is only written in the body, never our own, never no-reply.
 */
export type Channel = 'direct' | 'portal';

export type ReplyTarget = {
  target: string | null;
  source: 'from' | 'reply_to' | null;
  /** Why, in a word: `from`, `reply_to`, or why there is none. */
  reason:
    | 'from'
    | 'reply_to'
    | 'own_address'
    | 'no_reply_address'
    | 'portal_reply_to_missing'
    | 'portal_reply_to_ambiguous'
    | 'portal_reply_to_not_allowed';
  /** A direct email whose Reply-To differs from From: kept for staff, not used. */
  replyToDiffers?: string[];
};

const NO_REPLY_LOCALS = new Set(['no-reply', 'noreply', 'donotreply', 'do-not-reply']);

/** `Name+tag@Domain` -> `name@domain`. */
export function baseAddress(address: string): string {
  const [local = '', domain = ''] = address.trim().toLowerCase().split('@');
  return `${local.split('+')[0]}@${domain}`;
}

export function isNoReply(address: string): boolean {
  const local = address.trim().toLowerCase().split('@')[0] ?? '';
  return NO_REPLY_LOCALS.has(local.split('+')[0] ?? '');
}

/**
 * Ours: the platform's SELF_ADDRESSES and every system's inbound addresses,
 * with any plus variant of them (one mailbox receives them all).
 */
export function isOwnAddress(address: string, ownAddresses: readonly string[]): boolean {
  const base = baseAddress(address);
  return ownAddresses.some((own) => baseAddress(own) === base);
}

export function resolveReplyTarget(input: {
  channel: Channel;
  from: string;
  replyTo: readonly string[];
  portalAddresses: readonly string[];
  ownAddresses: readonly string[];
}): ReplyTarget {
  const from = input.from.trim().toLowerCase();
  const replyTo = [...new Set(input.replyTo.map((a) => a.trim().toLowerCase()).filter(Boolean))];
  const unusable = (address: string): ReplyTarget['reason'] | null => {
    if (isOwnAddress(address, input.ownAddresses)) return 'own_address';
    if (isNoReply(address)) return 'no_reply_address';
    return null;
  };

  if (input.channel === 'direct') {
    const problem = unusable(from);
    if (problem) return { target: null, source: null, reason: problem };
    const differs = replyTo.filter((address) => address !== from);
    return { target: from, source: 'from', reason: 'from', ...(differs.length > 0 ? { replyToDiffers: differs } : {}) };
  }

  if (replyTo.length === 0) return { target: null, source: null, reason: 'portal_reply_to_missing' };
  if (replyTo.length > 1) return { target: null, source: null, reason: 'portal_reply_to_ambiguous' };
  const candidate = replyTo[0]!;
  // The exact portal address, as design §3.2 says. Not its plus family: a simulated
  // portal can be a "Send mail as" alias (account+portal@) whose prospects are
  // account+pNNN@, and those must stay reachable.
  if (input.portalAddresses.some((portal) => portal.trim().toLowerCase() === candidate)) {
    return { target: null, source: null, reason: 'portal_reply_to_not_allowed' };
  }
  const problem = unusable(candidate);
  if (problem) return { target: null, source: null, reason: problem };
  return { target: candidate, source: 'reply_to', reason: 'reply_to' };
}

/**
 * Which addresses are ours, and which never take an answer. Moved from S3
 * (`domain/reply-target.ts`) when S4 became the second system that checks an
 * address before writing to it (ADR-0017 item 6).
 */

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

import type { InboundEmail } from './normalize.ts';

export type SkipReason =
  | 'self'
  | 'auto_submitted'
  | 'bulk'
  | 'no_message_id'
  | 'list'
  | 'bounce'
  | 'oversize'
  | 'sender_not_allowed';

export type FilterDecision = { accept: true } | { accept: false; reason: SkipReason; detail?: string };

export type FilterOptions = {
  addresses: string[];
  maxAttachmentBytes?: number;
  /**
   * INBOUND_SENDER_ALLOWLIST. Empty: every sender is accepted (normal
   * operation). Not empty: only these senders become work; anyone else is
   * dropped before anything is stored or answered. For a mailbox that also
   * receives other mail (a simulated pilot on an older account, ADR-0009), or
   * to open a pilot to a few tenants first.
   */
  allowedSenders?: string[];
};

const BOUNCE_SENDERS = ['mailer-daemon@', 'postmaster@'];

/**
 * Decides whether an inbound message can become work. Order matters: a message
 * from ourselves is dropped before we ever look at its headers, which is what
 * stops an auto-reply loop from opening a second request (Review Focus #1).
 */
export function classifyInbound(email: InboundEmail, options: FilterOptions): FilterDecision {
  if (!email.messageId) return { accept: false, reason: 'no_message_id' };

  const selfAddresses = new Set(options.addresses.map((value) => value.trim().toLowerCase()));
  if (email.from.address && selfAddresses.has(email.from.address)) {
    return { accept: false, reason: 'self', detail: email.from.address };
  }

  const allowed = new Set((options.allowedSenders ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean));
  if (allowed.size > 0 && !allowed.has(email.from.address.toLowerCase())) {
    return { accept: false, reason: 'sender_not_allowed', detail: email.from.address };
  }

  const autoSubmitted = (email.autoSubmitted ?? '').toLowerCase().trim();
  if (autoSubmitted !== '' && autoSubmitted !== 'no') {
    return { accept: false, reason: 'auto_submitted', detail: autoSubmitted };
  }

  const precedence = (email.precedence ?? '').toLowerCase().trim();
  if (precedence === 'bulk' || precedence === 'list' || precedence === 'junk') {
    return { accept: false, reason: 'bulk', detail: precedence };
  }

  if (email.listId) return { accept: false, reason: 'list' };

  const from = email.from.address.toLowerCase();
  if (BOUNCE_SENDERS.some((prefix) => from.startsWith(prefix))) {
    return { accept: false, reason: 'bounce', detail: from };
  }
  if ((email.contentType ?? '').toLowerCase().includes('report-type=delivery-status')) {
    return { accept: false, reason: 'bounce' };
  }
  if ((email.subject ?? '').toLowerCase().includes('undeliverable')) {
    return { accept: false, reason: 'bounce' };
  }

  const maxBytes = options.maxAttachmentBytes;
  if (maxBytes !== undefined) {
    const total = email.attachments.reduce((sum, attachment) => sum + attachment.bytes, 0);
    if (total > maxBytes) return { accept: false, reason: 'oversize', detail: `${total} bytes` };
  }

  return { accept: true };
}

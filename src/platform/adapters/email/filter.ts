import type { InboundEmail } from './normalize.ts';

export type SkipReason =
  | 'self'
  | 'auto_submitted'
  | 'bulk'
  | 'no_message_id'
  | 'list'
  | 'bounce'
  | 'sender_not_allowed';

export type FilterDecision = { accept: true } | { accept: false; reason: SkipReason; detail?: string };

export type FilterOptions = {
  addresses: string[];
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
  const selfAddresses = new Set(options.addresses.map((value) => value.trim().toLowerCase()));
  if (email.from.address && selfAddresses.has(email.from.address)) {
    return { accept: false, reason: 'self', detail: email.from.address };
  }

  // Before the allowlist and the auto-reply check: a bounce comes from a mail
  // server that is on no allowlist and calls itself an auto-reply, and the
  // router needs to see it as a bounce to find the email it is about.
  const sender = email.from.address.toLowerCase();
  if (email.deliveryReport || BOUNCE_SENDERS.some((prefix) => sender.startsWith(prefix))) {
    return { accept: false, reason: 'bounce', detail: sender };
  }

  if (!email.messageId) return { accept: false, reason: 'no_message_id' };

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

  if ((email.subject ?? '').toLowerCase().includes('undeliverable')) {
    return { accept: false, reason: 'bounce' };
  }

  // Large attachments do not drop the email: the request is still a request.
  // Intake stores attachments up to MAX_ATTACHMENT_BYTES and records the rest
  // as not stored (chaos test C11, 18 November 2026: a tenant's 12 MB video of
  // a leak used to make the whole email disappear without a reply).
  return { accept: true };
}

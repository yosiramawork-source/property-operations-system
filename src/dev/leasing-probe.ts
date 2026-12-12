/**
 * S3 plan task 0: can the simulator give every simulated prospective tenant a
 * sender address of their own from one Gmail test account?
 *
 * S3 recognises a person by email address (S3 design §7), while the S1 and S2
 * simulators send everything from one account (SIM_TENANT_EMAIL). The probe
 * sends three emails from that account to S3's address and reads back what the
 * system mailbox actually received:
 *
 *   1. From <account>+p001@…                              (a direct prospect)
 *   2. From <account>+portal@… with Reply-To <account>+p002@…  (a portal notification)
 *   3. From the account itself, for comparison
 *
 * Outcome A: Gmail keeps the plus addresses as sender, so each prospect gets
 * `+pNNN` and the portal `+portal`; ADR-0014 item 5 (allowlist accepts plus
 * addresses) is built in task 1. Outcome B: Gmail rewrites From to the account,
 * so the owner creates a second test account for the portal (plan task 0).
 *
 * Everything printed or logged goes through `redactor`: the test account and
 * the mailbox are the owner's own addresses and must not reach the repository
 * (scripts/push.ts refuses commits that contain them).
 */

export type ProbeKind = 'direct_plus' | 'portal_plus' | 'plain';

export type ProbeMessage = {
  kind: ProbeKind;
  from: string;
  fromName: string;
  replyTo: string | null;
  to: string;
  subject: string;
  text: string;
  messageId: string;
};

/** What the system mailbox received for one probe. */
export type ReceivedProbe = {
  kind: ProbeKind;
  /** Where Gmail put it: the inbox, Spam, or only in All Mail (archived by a filter). */
  folder: 'inbox' | 'spam' | 'all_mail_only';
  from: string | null;
  replyTo: string[];
  /** Gmail adds X-Google-Original-From when it replaced the sender. */
  originalFrom: string | null;
  auth: AuthSummary;
};

export type AuthSummary = { spf: string | null; dkim: string | null; dmarc: string | null };

export type ProbeOutcome = 'A' | 'B' | 'unclear';

export type ProbeVerdict = {
  outcome: ProbeOutcome;
  /** Plain-language reasons, already free of private addresses. */
  reasons: string[];
  /** Probes that landed in Spam: the poller reads only the inbox. */
  inSpam: ProbeKind[];
  missing: ProbeKind[];
};

/** `name+old@domain` + `tag` -> `name+tag@domain` (lower case). */
export function plusOf(address: string, tag: string): string {
  const [local, domain] = address.trim().toLowerCase().split('@');
  if (!local || !domain) throw new Error('the address must look like name@domain');
  return `${local.split('+')[0]}+${tag}@${domain}`;
}

/** The plain account behind a plus address: `name+tag@domain` -> `name@domain`. */
export function baseOf(address: string): string {
  const [local, domain] = address.trim().toLowerCase().split('@');
  if (!local || !domain) throw new Error('the address must look like name@domain');
  return `${local.split('+')[0]}@${domain}`;
}

const BODY = [
  'This is an automated probe for S3 plan task 0 (operator-platform).',
  'It checks which sender address the system mailbox receives. Please ignore it.',
].join('\n');

export function probeMessages(input: { account: string; target: string; stamp: number }): ProbeMessage[] {
  const account = baseOf(input.account);
  const make = (kind: ProbeKind, index: number, from: string, fromName: string, replyTo: string | null, label: string): ProbeMessage => ({
    kind,
    from,
    fromName,
    replyTo,
    to: input.target,
    subject: `[S3 probe ${input.stamp}] ${index}/3 ${label}`,
    text: BODY,
    messageId: `<leasing-probe-${input.stamp}-${index}@operator-platform.test>`,
  });
  return [
    make('direct_plus', 1, plusOf(account, 'p001'), 'Probe prospect P001', null, 'direct, plus address'),
    make('portal_plus', 2, plusOf(account, 'portal'), 'Listing portal (probe)', plusOf(account, 'p002'), 'portal, plus address with Reply-To'),
    make('plain', 3, account, 'Probe plain account', null, 'plain account'),
  ];
}

/** The first `spf=`, `dkim=` and `dmarc=` results of an Authentication-Results header. */
export function summarizeAuth(header: string | null): AuthSummary {
  const pick = (name: string): string | null => {
    const match = header?.match(new RegExp(`\\b${name}=([a-z]+)`, 'i'));
    return match ? match[1]!.toLowerCase() : null;
  };
  return { spf: pick('spf'), dkim: pick('dkim'), dmarc: pick('dmarc') };
}

const PUBLIC_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replaces the owner's addresses, and any plus variant of them, with
 * `<akun>` / `<mailbox>` (the names the plan uses). A private domain is
 * hidden too; gmail.com is not private.
 */
export function redactor(owned: { account: string; mailbox: string }): (text: string) => string {
  const rules = [
    { label: '<akun>', address: baseOf(owned.account) },
    { label: '<mailbox>', address: baseOf(owned.mailbox) },
  ].map(({ label, address }) => {
    const [local, domain] = address.split('@') as [string, string];
    return {
      pattern: new RegExp(`${escapeRegex(local)}(\\+[a-z0-9._-]*)?@${escapeRegex(domain)}`, 'gi'),
      replace: (_: string, plus: string | undefined) => `${label}${plus ?? ''}@${PUBLIC_DOMAINS.has(domain) ? domain : '<domain>'}`,
    };
  });
  return (text) => rules.reduce((out, rule) => out.replace(rule.pattern, rule.replace), text);
}

/**
 * Outcome A needs both plus senders kept and the portal's Reply-To kept.
 * Outcome B is a plus sender replaced by the plain account. Anything else
 * (a probe that did not arrive, a Reply-To that was dropped) is unclear and
 * blocks task 1 until it is understood.
 */
export function probeVerdict(sent: ProbeMessage[], received: (ReceivedProbe | null)[]): ProbeVerdict {
  const reasons: string[] = [];
  const missing = sent.filter((_, i) => !received[i]).map((m) => m.kind);
  const inSpam = received.filter((r): r is ReceivedProbe => r?.folder === 'spam').map((r) => r.kind);
  if (missing.length > 0) {
    reasons.push(`not found in the mailbox: ${missing.join(', ')}`);
    return { outcome: 'unclear', reasons, inSpam, missing };
  }

  let rewritten = false;
  let kept = 0;
  let replyToOk = true;
  sent.forEach((message, i) => {
    const got = received[i]!;
    if (message.kind === 'plain') {
      if (got.from !== message.from) reasons.push(`plain: From changed to ${got.from ?? '(none)'}`);
      return;
    }
    if (got.from === message.from) {
      kept += 1;
      reasons.push(`${message.kind}: From kept`);
    } else {
      rewritten = true;
      reasons.push(`${message.kind}: From became ${got.from ?? '(none)'}${got.originalFrom ? ` (X-Google-Original-From: ${got.originalFrom})` : ''}`);
    }
    if (message.replyTo) {
      const ok = got.replyTo.length === 1 && got.replyTo[0] === message.replyTo;
      if (!ok) replyToOk = false;
      reasons.push(`${message.kind}: Reply-To ${ok ? 'kept' : `became [${got.replyTo.join(', ')}]`}`);
    }
  });

  if (!replyToOk) {
    reasons.push('the portal format depends on Reply-To (S3 design §3.2): look before task 1');
    return { outcome: 'unclear', reasons, inSpam, missing };
  }
  if (rewritten) return { outcome: 'B', reasons, inSpam, missing };
  if (kept === 2) return { outcome: 'A', reasons, inSpam, missing };
  return { outcome: 'unclear', reasons, inSpam, missing };
}

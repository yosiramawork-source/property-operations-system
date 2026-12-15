import { createHash } from 'node:crypto';
import type { AddressObject, ParsedMail } from 'mailparser';
import { simpleParser } from 'mailparser';
import { stripQuotedReply } from '../../../shared/text.ts';

export type EmailAddress = { address: string; name: string | null };

export type InboundAttachment = {
  filename: string | null;
  mimeType: string;
  bytes: number;
  checksumSha256: string;
  content: Buffer;
};

export type InboundEmail = {
  messageId: string;
  from: EmailAddress;
  to: EmailAddress[];
  /**
   * The Reply-To addresses, lower case (ADR-0014 item 3). A listing portal puts
   * the prospect's address here. Each system decides whether to use it; S1 and
   * S2 do not. Absent only in hand-built test messages.
   */
  replyTo?: string[];
  subject: string | null;
  date: Date | null;
  text: string | null;
  html: string | null;
  inReplyTo: string | null;
  references: string[];
  autoSubmitted: string | null;
  precedence: string | null;
  listId: string | null;
  contentType: string | null;
  attachments: InboundAttachment[];
  /**
   * What a mail server reports about an email we sent (RFC 3464), when this
   * message is such a report. Absent or null for every other message.
   */
  deliveryReport?: DeliveryReport | null;
};

export type DeliveryReport = {
  /** The Message-ID of the email the report is about, in canonical form; null when the report does not say. */
  originalMessageId: string | null;
  recipients: {
    /** Final and original recipient, lower case: they differ when the mail was forwarded. */
    addresses: string[];
    /** `failed` is final; `delayed` is not. */
    action: string;
    status: string | null;
    diagnostic: string | null;
  }[];
};

export interface MailSource {
  poll(): Promise<InboundEmail[]>;
  /**
   * Tells the source this message has been dealt with (ingested, deduplicated
   * or deliberately skipped) and need not be handed out again by this process.
   */
  acknowledge?(email: InboundEmail): void;
}

/** `<ABC@Host> ` -> `abc@host`; empty input -> empty string. */
export function normalizeMessageId(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .replace(/[<>,]/g, '')
    .trim()
    .toLowerCase();
}

function headerValue(mail: ParsedMail, name: string): string | null {
  const raw = mail.headers.get(name);
  if (raw === undefined) return null;
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return raw.join(', ');
  // Content-Type arrives parsed. As plain String() it was "[object Object]", so
  // the filter's check for a delivery report never matched (15 December 2026).
  const structured = raw as { value?: unknown; params?: Record<string, string> };
  if (typeof structured.value === 'string') {
    return [structured.value, ...Object.entries(structured.params ?? {}).map(([key, value]) => `${key}=${value}`)].join('; ');
  }
  return String(raw);
}

/** A header of a block of header lines, folded lines joined; null when absent. */
function fieldOf(block: string, name: string): string | null {
  const unfolded = block.replace(/\r?\n[ \t]+/g, ' ');
  const match = new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(unfolded);
  return match ? match[1]!.trim() || null : null;
}

/**
 * Reads a delivery status notification. The mail parser gives the machine part
 * (`message/delivery-status`) as text and the returned email as an attachment.
 *
 * One Message-ID only, from the most exact source there is: the returned email
 * itself, then the report's own field, then the header the report answers.
 * `References` comes last and only its last entry counts, because the earlier
 * ones are other emails of the same thread that did arrive.
 */
function readDeliveryReport(mail: ParsedMail, contentType: string | null, references: readonly string[]): DeliveryReport | null {
  if (!/^multipart\/report\b/i.test(contentType ?? '') || !/report-type="?delivery-status/i.test(contentType ?? '')) return null;
  const text = mail.text ?? '';
  const recipients: DeliveryReport['recipients'] = [];
  for (const block of text.split(/\r?\n[ \t]*\r?\n/)) {
    const final = fieldOf(block, 'Final-Recipient');
    const action = fieldOf(block, 'Action');
    if (!final || !action) continue;
    const addresses = [final, fieldOf(block, 'Original-Recipient')]
      .filter((value): value is string => value !== null)
      .map((value) => value.slice(value.indexOf(';') + 1).trim().replace(/^<|>$/g, '').toLowerCase());
    recipients.push({
      addresses: [...new Set(addresses)],
      action: action.toLowerCase(),
      status: fieldOf(block, 'Status'),
      diagnostic: fieldOf(block, 'Diagnostic-Code'),
    });
  }
  const returned = (mail.attachments ?? []).find((a) => /^(message\/|text\/rfc822-headers)/i.test(a.contentType));
  const returnedHeaders = returned ? returned.content.toString('utf8').split(/\r?\n\r?\n/)[0]! : '';
  const originalMessageId =
    normalizeMessageId(fieldOf(returnedHeaders, 'Message-ID')) ||
    normalizeMessageId(fieldOf(text, 'X-Original-Message-ID')) ||
    normalizeMessageId(mail.inReplyTo ?? null) ||
    references.at(-1) ||
    null;
  return { originalMessageId, recipients };
}

function addressList(value: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  if (!value) return [];
  const objects = Array.isArray(value) ? value : [value];
  const out: EmailAddress[] = [];
  for (const object of objects) {
    for (const entry of object.value ?? []) {
      if (entry.address) out.push({ address: entry.address.toLowerCase(), name: entry.name || null });
    }
  }
  return out;
}

export function htmlToText(html: string): string {
  const withoutHead = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
  const withBreaks = withoutHead
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ');
  const stripped = withBreaks.replace(/<[^>]+>/g, ' ');
  const decoded = stripped
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
  return decoded
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();
}

export async function parseEml(raw: Buffer): Promise<InboundEmail> {
  const mail = await simpleParser(raw);

  const text = mail.text && mail.text.trim().length > 0 ? stripQuotedReply(mail.text) : null;
  const html = typeof mail.html === 'string' ? mail.html : null;
  const fallbackText = text ?? (html ? stripQuotedReply(htmlToText(html)) : null);

  const referencesHeader = headerValue(mail, 'references');
  const references = referencesHeader
    ? referencesHeader
        .split(/\s+/)
        .map((value) => normalizeMessageId(value))
        .filter((value) => value.length > 0)
    : [];

  const contentType = headerValue(mail, 'content-type');

  return {
    messageId: normalizeMessageId(mail.messageId),
    from: addressList(mail.from)[0] ?? { address: '', name: null },
    to: addressList(mail.to),
    replyTo: addressList(mail.replyTo).map((entry) => entry.address),
    subject: mail.subject ?? null,
    date: mail.date ?? null,
    text: fallbackText,
    html,
    inReplyTo: normalizeMessageId(mail.inReplyTo ?? null) || null,
    references,
    autoSubmitted: headerValue(mail, 'auto-submitted'),
    precedence: headerValue(mail, 'precedence'),
    listId: headerValue(mail, 'list-id'),
    contentType,
    deliveryReport: readDeliveryReport(mail, contentType, references),
    attachments: (mail.attachments ?? []).map((attachment) => ({
      filename: attachment.filename ?? null,
      mimeType: attachment.contentType,
      bytes: attachment.size,
      checksumSha256: createHash('sha256').update(attachment.content).digest('hex'),
      content: attachment.content,
    })),
  };
}

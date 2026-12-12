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
  return String(raw);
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
    contentType: headerValue(mail, 'content-type'),
    attachments: (mail.attachments ?? []).map((attachment) => ({
      filename: attachment.filename ?? null,
      mimeType: attachment.contentType,
      bytes: attachment.size,
      checksumSha256: createHash('sha256').update(attachment.content).digest('hex'),
      content: attachment.content,
    })),
  };
}

import nodemailer, { type Transporter } from 'nodemailer';
import type { SmtpConfig } from '../../config.ts';
import { AuthError, PermanentError, TransientError } from '../../../shared/errors.ts';

export type OutboundMail = {
  to: string;
  subject: string;
  text: string;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  /**
   * Where the recipient's answer should go (ADR-0014 item 2). Without it the
   * answer goes to the mailbox's base address, which belongs to S1.
   */
  replyTo?: string;
  /**
   * The sender, when it is not SMTP_FROM (ADR-0018 item 4). Gmail keeps it
   * only for an address registered as a "Send mail as" alias of the account;
   * otherwise Gmail writes the account address instead.
   */
  from?: string;
};

export type SendResult = { providerMessageId: string | null };

export interface MailSender {
  send(mail: OutboundMail): Promise<SendResult>;
  close(): void;
}

const PERMANENT_RECIPIENT_CODES = new Set([550, 551, 553]);

export class FakeMailSender implements MailSender {
  readonly sent: OutboundMail[] = [];
  private readonly behaviour: 'ok' | 'transient' | 'undeliverable';

  constructor(behaviour: 'ok' | 'transient' | 'undeliverable' = 'ok') {
    this.behaviour = behaviour;
  }

  async send(mail: OutboundMail): Promise<SendResult> {
    if (this.behaviour === 'transient') throw new TransientError('smtp unavailable (simulated)');
    if (this.behaviour === 'undeliverable') {
      throw new PermanentError('recipient rejected (simulated)', { responseCode: 550 });
    }
    this.sent.push(mail);
    return { providerMessageId: mail.messageId };
  }

  close(): void {
    // nothing to close
  }
}

export function createSmtpSender(config: SmtpConfig): MailSender {
  const transport: Transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.user && config.password ? { user: config.user, pass: config.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
  });

  return {
    async send(mail: OutboundMail): Promise<SendResult> {
      try {
        const info = await transport.sendMail({
          from: mail.from ?? config.from,
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          messageId: mail.messageId,
          inReplyTo: mail.inReplyTo ?? undefined,
          references: mail.references,
          ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
          headers: { 'Auto-Submitted': 'auto-generated' },
        });
        return { providerMessageId: info.messageId ?? mail.messageId };
      } catch (error) {
        const candidate = error as { code?: string; responseCode?: number; message?: string };
        if (candidate.code === 'EAUTH' || candidate.code === 'ENOAUTH') {
          throw new AuthError(`smtp authentication failed: ${candidate.message ?? 'unknown'}`);
        }
        if (candidate.responseCode && PERMANENT_RECIPIENT_CODES.has(candidate.responseCode)) {
          throw new PermanentError(`smtp rejected recipient (${candidate.responseCode})`, {
            responseCode: candidate.responseCode,
          });
        }
        throw new TransientError(`smtp send failed: ${candidate.message ?? String(error)}`);
      }
    },
    close(): void {
      transport.close();
    },
  };
}

import { ImapFlow } from 'imapflow';
import type { ImapConfig } from '../../config.ts';
import type { InboundEmail, MailSource } from './normalize.ts';
import { parseEml } from './normalize.ts';

/**
 * Production email source for phase 1a: IMAP polling of a dedicated mailbox.
 *
 * Messages are fetched UNSEEN and are deliberately *not* marked as seen: the
 * ingest step deduplicates on Message-ID, so a re-fetch is harmless, while
 * marking seen before ingest succeeds could lose a request (ADR-0003).
 */
export class ImapMailSource implements MailSource {
  private readonly config: ImapConfig;
  private readonly mailbox: string;

  constructor(config: ImapConfig, mailbox: string = 'INBOX') {
    this.config = config;
    this.mailbox = mailbox;
    if (!config.host || !config.user || !config.password) {
      throw new Error('ImapMailSource requires IMAP_HOST, IMAP_USER and IMAP_PASSWORD');
    }
  }

  async poll(): Promise<InboundEmail[]> {
    const client = new ImapFlow({
      host: this.config.host,
      port: this.config.port,
      secure: this.config.secure,
      auth: { user: this.config.user, pass: this.config.password },
      logger: false,
      socketTimeout: 60_000,
      greetingTimeout: 15_000,
    });

    const emails: InboundEmail[] = [];
    await client.connect();
    const lock = await client.getMailboxLock(this.mailbox);
    try {
      const uids = (await client.search({ seen: false }, { uid: true })) || [];
      for (const uid of uids) {
        const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!message || !message.source) continue;
        emails.push(await parseEml(message.source));
      }
    } finally {
      lock.release();
      await client.logout();
    }
    return emails;
  }
}

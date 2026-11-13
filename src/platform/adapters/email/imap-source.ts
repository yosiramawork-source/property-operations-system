import { ImapFlow } from 'imapflow';
import type { ImapConfig } from '../../config.ts';
import { log } from '../../observability/logger.ts';
import type { InboundEmail, MailSource } from './normalize.ts';
import { parseEml } from './normalize.ts';

/**
 * Production email source for phase 1a: IMAP polling of a dedicated mailbox.
 *
 * Messages are fetched UNSEEN and are deliberately *not* marked as seen: the
 * ingest step deduplicates on Message-ID, so a re-fetch is harmless, while
 * marking seen before ingest succeeds could lose a request (ADR-0003).
 *
 * The mailbox is never modified, so "already dealt with" is remembered in this
 * process only: an acknowledged message is not downloaded again until the
 * poller restarts. After a restart everything unseen is offered once more and
 * ingest deduplicates it.
 */
export class ImapMailSource implements MailSource {
  private readonly config: ImapConfig;
  private readonly mailbox: string;
  /** `<uidValidity>:<uid>` of messages that need no further download. */
  private handled = new Set<string>();
  private readonly keyOf = new WeakMap<InboundEmail, string>();

  constructor(config: ImapConfig, mailbox: string = 'INBOX') {
    this.config = config;
    this.mailbox = mailbox;
    if (!config.host || !config.user || !config.password) {
      throw new Error('ImapMailSource requires IMAP_HOST, IMAP_USER and IMAP_PASSWORD');
    }
  }

  acknowledge(email: InboundEmail): void {
    const key = this.keyOf.get(email);
    if (key) this.handled.add(key);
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
      const validity = client.mailbox ? String(client.mailbox.uidValidity) : '0';
      const uids = (await client.search({ seen: false }, { uid: true })) || [];
      const keys = uids.map((uid) => `${validity}:${uid}`);

      // Forget messages that left the unseen set, so the memory stays bounded
      // by what is actually in the mailbox.
      const current = new Set(keys);
      this.handled = new Set([...this.handled].filter((key) => current.has(key)));

      for (const [index, uid] of uids.entries()) {
        const key = keys[index]!;
        if (this.handled.has(key)) continue;

        // A fetch failure is a connection problem: let it fail the tick and be retried.
        const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!message || !message.source) continue;

        try {
          const email = await parseEml(message.source);
          this.keyOf.set(email, key);
          emails.push(email);
        } catch (error) {
          // An unparseable message will not parse on the next tick either. Report
          // it once per process and keep reading the messages behind it.
          this.handled.add(key);
          log('error', 'imap.message_unreadable', {
            uid,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } finally {
      lock.release();
      await client.logout();
    }
    return emails;
  }
}

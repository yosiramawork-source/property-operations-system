import { ImapFlow } from 'imapflow';
import type { ImapConfig } from '../../config.ts';
import { log } from '../../observability/logger.ts';
import type { InboundEmail, MailSource } from './normalize.ts';
import { parseEml } from './normalize.ts';

/** The part of an IMAP client this source uses; a fake stands in for it in tests. */
export type ImapClient = Pick<
  ImapFlow,
  'connect' | 'getMailboxLock' | 'search' | 'fetchOne' | 'messageFlagsAdd' | 'logout' | 'close' | 'on'
> & {
  mailbox: ImapFlow['mailbox'];
};

const SEEN = '\\Seen';

/**
 * Production email source for phase 1a: IMAP polling of a dedicated mailbox.
 *
 * Messages are fetched UNSEEN. A message is marked `\Seen` only *after* the
 * poller acknowledged it, that is after ingest stored it, or settled it as a
 * duplicate or a deliberate skip: marking it before ingest succeeds could lose
 * a request (ADR-0003). The flag is set at the start of the next poll, on the
 * same connection that searches; a crash in between only means the message is
 * offered once more and ingest deduplicates it. A message that failed to
 * ingest, or went to an unknown recipient, is never acknowledged and so stays
 * unread and is offered again.
 *
 * Until 18 November 2026 the mailbox was never modified. The chaos tests showed
 * the cost: every message stayed unread forever, and each poller restart
 * downloaded all of them again (about 150 took 100 seconds, while new requests
 * waited behind them). See ADR-0003, update of 18 November.
 */
export class ImapMailSource implements MailSource {
  private readonly mailbox: string;
  private readonly createClient: () => ImapClient;
  /** `<uidValidity>:<uid>` of messages that need no further download. */
  private handled = new Set<string>();
  /** Acknowledged since the last poll: marked `\Seen` at the start of the next one. */
  private pendingSeen = new Set<string>();
  private readonly keyOf = new WeakMap<InboundEmail, string>();

  constructor(config: ImapConfig, mailbox: string = 'INBOX', createClient?: () => ImapClient) {
    this.mailbox = mailbox;
    if (!config.host || !config.user || !config.password) {
      throw new Error('ImapMailSource requires IMAP_HOST, IMAP_USER and IMAP_PASSWORD');
    }
    this.createClient =
      createClient ??
      (() =>
        new ImapFlow({
          host: config.host,
          port: config.port,
          secure: config.secure,
          auth: { user: config.user, pass: config.password },
          logger: false,
          socketTimeout: 60_000,
          greetingTimeout: 15_000,
        }));
  }

  acknowledge(email: InboundEmail): void {
    const key = this.keyOf.get(email);
    if (!key) return;
    this.handled.add(key);
    this.pendingSeen.add(key);
  }

  async poll(): Promise<InboundEmail[]> {
    const client = this.createClient();
    // ImapFlow reports a dead socket as an 'error' event; without a listener
    // that event kills the process. Chaos test C6 (18 November 2026): after a
    // failed login the half-open connection timed out later and took the
    // poller down. The command that was running already failed on its own.
    client.on('error', (error: Error) => {
      log('warn', 'imap.connection_error', { error: error.message || String(error) });
    });
    const emails: InboundEmail[] = [];
    try {
      await client.connect();
    } catch (error) {
      client.close(); // never leave a half-open connection behind
      throw error;
    }
    const lock = await client.getMailboxLock(this.mailbox);
    try {
      const validity = client.mailbox ? String(client.mailbox.uidValidity) : '0';

      // Settle last poll's messages first. A different UIDVALIDITY means the
      // mailbox was rebuilt and those UIDs no longer name the same messages.
      const prefix = `${validity}:`;
      const settled = [...this.pendingSeen]
        .filter((key) => key.startsWith(prefix))
        .map((key) => Number(key.slice(prefix.length)));
      if (settled.length > 0) await client.messageFlagsAdd(settled, [SEEN], { uid: true });
      this.pendingSeen.clear();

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
          // it once per process and keep reading the messages behind it. It stays
          // unread, so a person looking at the mailbox can still find it.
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

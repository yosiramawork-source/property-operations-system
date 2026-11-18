import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { FixtureMailSource } from '../src/platform/adapters/email/fixture-source.ts';
import { ImapMailSource } from '../src/platform/adapters/email/imap-source.ts';
import { ingestBatch } from '../src/systems/s1-maintenance/steps/ingest-email.ts';
import { log } from '../src/platform/observability/logger.ts';
import type { MailSource } from '../src/platform/adapters/email/normalize.ts';
import { errorMessage } from '../src/shared/errors.ts';
import { recordPollAttempt } from '../src/platform/observability/poller-status.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

const source: MailSource =
  config.mail.mode === 'imap' && config.mail.imap
    ? new ImapMailSource(config.mail.imap)
    : new FixtureMailSource(config.mail.fixtureDir);

// One status row per mailbox, so the alert check can tell a broken mailbox from a quiet one.
const mailboxName = config.mail.mode === 'imap' && config.mail.imap ? `imap:${config.mail.imap.user.toLowerCase()}` : `fixture:${config.mail.fixtureDir}`;
const record = async (result: { ok: true } | { ok: false; error: string }): Promise<void> => {
  try {
    await recordPollAttempt(db, mailboxName, result);
  } catch (error) {
    // The database may be the thing that is down; the alert check reports that itself.
    log('warn', 'poller.status_not_recorded', { error: errorMessage(error) });
  }
};

let stopping = false;
process.on('SIGTERM', () => {
  stopping = true;
});
process.on('SIGINT', () => {
  stopping = true;
});

log('info', 'poller.started', {
  mode: config.mail.mode,
  interval_ms: config.pollIntervalMs,
});

while (!stopping) {
  try {
    const emails = await source.poll();
    await record({ ok: true });
    for (const outcome of await ingestBatch({ db, config }, emails)) {
      if (!outcome.ok) {
        // Not acknowledged: it is offered again next tick, without blocking the rest.
        log('error', 'email.ingest_failed', {
          message_id: outcome.email.messageId,
          error: errorMessage(outcome.error),
        });
        continue;
      }
      const { result, email } = outcome;
      log(result.kind === 'unknown_recipient' ? 'warn' : 'info', 'email.ingested', {
        result: result.kind,
        message_id: email.messageId,
        ...(result.kind === 'skipped' ? { reason: result.reason } : {}),
        ...(result.kind === 'unknown_recipient' ? { address: result.address } : {}),
      });
      // An unknown recipient is a configuration gap that may be fixed later, so
      // that message stays eligible; everything else is settled.
      if (result.kind !== 'unknown_recipient') source.acknowledge?.(email);
    }
  } catch (error) {
    // A mailbox problem must not kill the poller; it is retried next tick.
    log('error', 'poller.tick_failed', {
      error: errorMessage(error),
    });
    await record({ ok: false, error: errorMessage(error) });
  }
  await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
}

await db.close();
log('info', 'poller.stopped', {});

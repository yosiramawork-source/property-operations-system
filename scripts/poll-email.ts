import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { FixtureMailSource } from '../src/platform/adapters/email/fixture-source.ts';
import { ImapMailSource } from '../src/platform/adapters/email/imap-source.ts';
import { ingestEmail } from '../src/systems/s1-maintenance/steps/ingest-email.ts';
import { log } from '../src/platform/observability/logger.ts';
import type { MailSource } from '../src/platform/adapters/email/normalize.ts';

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
    for (const email of emails) {
      const result = await ingestEmail({ db, config }, email);
      log('info', 'email.ingested', {
        result: result.kind,
        message_id: email.messageId,
        ...(result.kind === 'skipped' ? { reason: result.reason } : {}),
        ...(result.kind === 'unknown_recipient' ? { address: result.address } : {}),
      });
    }
  } catch (error) {
    // A mailbox problem must not kill the poller; it is retried next tick.
    log('error', 'poller.tick_failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
}

await db.close();
log('info', 'poller.stopped', {});

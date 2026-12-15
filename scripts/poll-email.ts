import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { FixtureMailSource } from '../src/platform/adapters/email/fixture-source.ts';
import { ImapMailSource } from '../src/platform/adapters/email/imap-source.ts';
import { isSettled, routeBatch } from '../src/platform/adapters/email/router.ts';
import { bounceTargetsOf, emailHandlersOf } from '../src/platform/system-module.ts';
import { SYSTEMS } from '../src/systems/registry.ts';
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
// One mailbox, every system: each message goes to the system that owns its recipient address (ADR-0011).
const handlers = emailHandlersOf(SYSTEMS);
// A bounce marks the email it is about as not delivered (ADR-0019).
const bounceTargets = bounceTargetsOf(SYSTEMS);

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
  systems: Object.keys(handlers),
});

while (!stopping) {
  try {
    const emails = await source.poll();
    await record({ ok: true });
    for (const item of await routeBatch({ db, config }, emails, handlers, bounceTargets)) {
      if (!item.ok) {
        // Not acknowledged: it is offered again next tick, without blocking the rest.
        log('error', 'email.ingest_failed', {
          message_id: item.email.messageId,
          error: errorMessage(item.error),
        });
        continue;
      }
      const { outcome, email } = item;
      const settled = isSettled(outcome);
      const bounce = outcome.kind === 'skipped' ? outcome.bounce : undefined;
      log(settled && bounce?.kind !== 'unmatched' ? 'info' : 'warn', 'email.ingested', {
        result: outcome.kind,
        message_id: email.messageId,
        ...(outcome.kind === 'skipped' ? { reason: outcome.reason } : {}),
        ...(bounce ? { bounce: bounce.kind } : {}),
        ...(bounce && 'notificationId' in bounce ? { notification_id: bounce.notificationId, template: bounce.templateKey, system: bounce.systemKey } : {}),
        ...(bounce?.kind === 'unmatched' ? { bounce_detail: bounce.why } : {}),
        ...(outcome.kind === 'unknown_recipient' ? { address: outcome.address } : {}),
        ...(outcome.kind === 'routed'
          ? {
              systems: outcome.results.map((routed) => `${routed.systemKey}:${routed.result.kind}`).join(','),
              ...(outcome.unhandled.length > 0 ? { unhandled: outcome.unhandled.join(',') } : {}),
            }
          : {}),
      });
      // An unknown recipient, or a system with no handler here, is a
      // configuration gap that may be fixed later, so that message stays
      // eligible; everything else is settled.
      if (settled) source.acknowledge?.(email);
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

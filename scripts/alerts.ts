import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { checkAlerts, type Alert } from '../src/platform/observability/metrics.ts';
import { notificationTablesOf, systemAlertsOf } from '../src/platform/system-module.ts';
import { SYSTEMS } from '../src/systems/registry.ts';
import { notifyAlertCheckFailed, notifyAlerts } from '../src/platform/observability/alert-notify.ts';
import { createSmtpSender } from '../src/platform/adapters/email/smtp-sender.ts';
import { errorMessage } from '../src/shared/errors.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

// Without flags: print the alerts and exit 1 on a critical one (for a person).
// With --notify (T-C6, cron every 15 minutes): also email OPS_ALERT_EMAILS when
// an alert appears, every few hours while it lasts, and once when it clears.
const notify = process.argv.includes('--notify');

const config = loadConfig();
const db = createDb(config.databaseUrl);
const checkedAt = new Date();

function smtpOrExplain(): ReturnType<typeof createSmtpSender> | null {
  if (config.mail.smtp) return createSmtpSender(config.mail.smtp);
  console.error('alerts --notify needs SMTP_HOST and SMTP_FROM; nothing was sent');
  process.exitCode = 2;
  return null;
}

try {
  let alerts: Alert[] | null = null;
  try {
    alerts = [
      ...(await checkAlerts(db, checkedAt, { notificationTables: notificationTablesOf(SYSTEMS) })),
      ...(await systemAlertsOf(SYSTEMS, db, checkedAt)),
    ];
  } catch (error) {
    // Every alert is read from the database; when it cannot be read, that is
    // the alert. Chaos test C4 (18 November 2026): this script used to crash
    // while the database was down, so nobody heard about the outage.
    const detail = errorMessage(error);
    console.log(JSON.stringify({ checked_at: checkedAt.toISOString(), alerts: [{ code: 'database_unreachable', severity: 'critical', detail }] }));
    process.exitCode = 1;
    const mail = notify ? smtpOrExplain() : null;
    if (mail) {
      try {
        const result = await notifyAlertCheckFailed(mail, { error, recipients: config.opsAlertEmails, deployment: config.tenantId, now: checkedAt });
        console.log(JSON.stringify({ notify: { newAlerts: [result.code], reminders: [], resolved: [], emailed: result.emailed } }));
      } finally {
        mail.close();
      }
    }
  }

  if (alerts !== null) {
    console.log(JSON.stringify({ checked_at: checkedAt.toISOString(), alerts }));
    const mail = notify ? smtpOrExplain() : null;
    if (mail) {
      try {
        const result = await notifyAlerts(db, mail, {
          alerts,
          recipients: config.opsAlertEmails,
          deployment: config.tenantId,
          now: checkedAt,
        });
        console.log(JSON.stringify({ notify: result }));
      } catch (error) {
        // Outgoing mail is down (chaos test C7). The alerts are printed above and
        // the state is unchanged, so the next run tries to email them again.
        console.error(`could not email the alerts: ${errorMessage(error)}`);
        process.exitCode = 2;
      } finally {
        mail.close();
      }
    }
    if (process.exitCode === undefined && alerts.some((alert) => alert.severity === 'critical')) process.exitCode = 1;
  }
} finally {
  await db.close();
}

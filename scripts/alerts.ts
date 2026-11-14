import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { checkAlerts } from '../src/platform/observability/metrics.ts';
import { notifyAlerts } from '../src/platform/observability/alert-notify.ts';
import { createSmtpSender } from '../src/platform/adapters/email/smtp-sender.ts';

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

try {
  const checkedAt = new Date();
  const alerts = await checkAlerts(db, checkedAt);
  console.log(JSON.stringify({ checked_at: checkedAt.toISOString(), alerts }));

  if (notify) {
    if (!config.mail.smtp) {
      console.error('alerts --notify needs SMTP_HOST and SMTP_FROM; nothing was sent');
      process.exitCode = 2;
    } else {
      const mail = createSmtpSender(config.mail.smtp);
      try {
        const result = await notifyAlerts(db, mail, {
          alerts,
          recipients: config.opsAlertEmails,
          deployment: config.tenantId,
          now: checkedAt,
        });
        console.log(JSON.stringify({ notify: result }));
      } finally {
        mail.close();
      }
    }
  }
  if (process.exitCode === undefined && alerts.some((alert) => alert.severity === 'critical')) process.exitCode = 1;
} finally {
  await db.close();
}

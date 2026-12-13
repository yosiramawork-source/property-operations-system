import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { renderWeeklyReport, sendWeeklyReport, weeklyNumbers } from '../src/platform/observability/weekly-report.ts';
import { notificationTablesOf } from '../src/platform/system-module.ts';
import { SYSTEMS } from '../src/systems/registry.ts';
import { createSmtpSender } from '../src/platform/adapters/email/smtp-sender.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

// T-E3: the last 7 days for TENANT_ID, emailed to OPS_ALERT_EMAILS.
// Cron, Monday 07:00 UTC:  0 7 * * 1   ... node scripts/weekly-report.ts
// --dry-run prints the report and sends nothing.
const dryRun = process.argv.includes('--dry-run');

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  const now = new Date();
  const numbers = await weeklyNumbers(db, { tenantId: config.tenantId, to: now, alerts: { notificationTables: notificationTablesOf(SYSTEMS) } });
  const report = renderWeeklyReport(numbers, config.tenantId);
  // Each system adds its own section (ADR-0011); the platform report stays first.
  const from = new Date(now.getTime() - 7 * 86_400_000);
  for (const system of SYSTEMS) {
    if (system.weeklySection) report.text += '\n\n' + (await system.weeklySection(db, { tenantId: config.tenantId, from, to: now }));
  }
  console.log(`${report.subject}\n\n${report.text}`);

  if (!dryRun) {
    if (!config.mail.smtp) {
      console.error('\nweekly-report needs SMTP_HOST and SMTP_FROM; nothing was sent (use --dry-run to only print)');
      process.exitCode = 2;
    } else {
      const mail = createSmtpSender(config.mail.smtp);
      try {
        await sendWeeklyReport(mail, report, config.opsAlertEmails, config.tenantId, now);
        console.log(`\nsent to ${config.opsAlertEmails.join(', ')}`);
      } finally {
        mail.close();
      }
    }
  }
} finally {
  await db.close();
}

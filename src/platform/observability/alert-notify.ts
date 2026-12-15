import type { MailSender } from '../adapters/email/smtp-sender.ts';
import type { Db } from '../state/db.ts';
import type { Alert } from './metrics.ts';
import { errorMessage } from '../../shared/errors.ts';

/**
 * T-C6: turns the alert list into email for the operator, without repeating
 * the same alert every 15 minutes. State lives in ops_alert_state (migration
 * 008) and changes only after the email was accepted by the SMTP server, so a
 * failed send is retried on the next run instead of being forgotten.
 */
export type AlertNotifyResult = {
  newAlerts: string[];
  reminders: string[];
  resolved: string[];
  emailed: boolean;
};

type StateRow = { code: string; severity: Alert['severity']; detail: string; last_notified_at: Date; resolved_at: Date | null };

export const REMIND_AFTER_HOURS = 6;

/**
 * One Message-ID per recipient, by position in the list. It used to carry the
 * recipient's address, and a Message-ID is logged: the address slipped past
 * the log redaction (S3 laptop report, finding 7).
 */
function alertMessageId(prefix: string, now: Date, index: number, deployment: string): string {
  return `<${prefix}-${now.getTime()}-${index + 1}@${deployment}>`;
}

export async function notifyAlerts(
  db: Db,
  mail: MailSender,
  input: { alerts: Alert[]; recipients: string[]; deployment: string; now?: Date; remindAfterHours?: number },
): Promise<AlertNotifyResult> {
  if (input.recipients.length === 0) {
    throw new Error('OPS_ALERT_EMAILS is empty: an alert nobody receives is not an alert');
  }
  const now = input.now ?? new Date();
  const remindMs = (input.remindAfterHours ?? REMIND_AFTER_HOURS) * 3_600_000;

  const state = new Map(
    (await db.query<StateRow>('SELECT code, severity, detail, last_notified_at, resolved_at FROM ops_alert_state')).map(
      (row) => [row.code, row],
    ),
  );
  const active = new Map(input.alerts.map((alert) => [alert.code, alert]));

  const newAlerts = input.alerts.filter((alert) => {
    const row = state.get(alert.code);
    return !row || row.resolved_at !== null;
  });
  const reminders = input.alerts.filter((alert) => {
    const row = state.get(alert.code);
    return row && row.resolved_at === null && now.getTime() - new Date(row.last_notified_at).getTime() >= remindMs;
  });
  const resolved = [...state.values()].filter((row) => row.resolved_at === null && !active.has(row.code));

  const result: AlertNotifyResult = {
    newAlerts: newAlerts.map((a) => a.code),
    reminders: reminders.map((a) => a.code),
    resolved: resolved.map((r) => r.code),
    emailed: false,
  };
  if (newAlerts.length + reminders.length + resolved.length === 0) return result;

  const worst = [...newAlerts, ...reminders].some((a) => a.severity === 'critical')
    ? 'CRITICAL'
    : newAlerts.length + reminders.length > 0
      ? 'warning'
      : 'resolved';
  const codes = [...newAlerts, ...reminders].map((a) => a.code);
  const subject =
    worst === 'resolved'
      ? `[${input.deployment}] resolved: ${result.resolved.join(', ')}`
      : `[${input.deployment}] ${worst}: ${codes.join(', ')}${resolved.length > 0 ? ` (resolved: ${result.resolved.join(', ')})` : ''}`;

  const lines = [`Checked at ${now.toISOString()} on ${input.deployment}.`, ''];
  if (newAlerts.length > 0) {
    lines.push('NEW');
    for (const a of newAlerts) lines.push(`  ${a.severity.toUpperCase()}  ${a.code}: ${a.detail}`);
    lines.push('');
  }
  if (reminders.length > 0) {
    lines.push(`STILL ACTIVE (reminder every ${input.remindAfterHours ?? REMIND_AFTER_HOURS} h)`);
    for (const a of reminders) lines.push(`  ${a.severity.toUpperCase()}  ${a.code}: ${a.detail}`);
    lines.push('');
  }
  if (resolved.length > 0) {
    lines.push('RESOLVED');
    for (const r of resolved) lines.push(`  ${r.code} (was: ${r.detail})`);
    lines.push('');
  }
  lines.push('What to do: docs/runbooks/s1-email-operations.md, section 4 (incident playbook).');

  const text = lines.join('\n');
  for (const [index, to] of input.recipients.entries()) {
    await mail.send({
      to,
      subject,
      text,
      messageId: alertMessageId('ops-alert', now, index, input.deployment),
    });
  }
  result.emailed = true;

  await db.tx(async (tx) => {
    for (const a of [...newAlerts, ...reminders]) {
      await tx.query(
        `INSERT INTO ops_alert_state (code, severity, detail, first_seen_at, last_notified_at, resolved_at)
         VALUES ($1, $2, $3, $4, $4, NULL)
         ON CONFLICT (code) DO UPDATE
           SET severity = EXCLUDED.severity, detail = EXCLUDED.detail, last_notified_at = EXCLUDED.last_notified_at,
               first_seen_at = CASE WHEN ops_alert_state.resolved_at IS NULL THEN ops_alert_state.first_seen_at ELSE EXCLUDED.first_seen_at END,
               resolved_at = NULL`,
        [a.code, a.severity, a.detail, now],
      );
    }
    for (const r of resolved) {
      await tx.query('UPDATE ops_alert_state SET resolved_at = $2 WHERE code = $1', [r.code, now]);
    }
  });
  return result;
}

/**
 * The alert check itself could not read the database. Every other alert lives
 * in the database, so without this an outage of the database is the one
 * failure nobody hears about: in the chaos tests of 18 November 2026 the check
 * simply crashed while the database was down.
 *
 * There is no state to deduplicate against (it lives in the database that is
 * down), so this email goes out on every check, every 15 minutes, until the
 * database answers again. The next normal check then reports whatever the
 * outage left behind (waiting runs, a stale worker).
 */
export async function notifyAlertCheckFailed(
  mail: MailSender,
  input: { error: unknown; recipients: string[]; deployment: string; now?: Date },
): Promise<{ code: 'database_unreachable'; emailed: boolean }> {
  if (input.recipients.length === 0) {
    throw new Error('OPS_ALERT_EMAILS is empty: an alert nobody receives is not an alert');
  }
  const now = input.now ?? new Date();
  const reason = errorMessage(input.error);
  const text = [
    `Checked at ${now.toISOString()} on ${input.deployment}.`,
    '',
    'NEW',
    `  CRITICAL  database_unreachable: the alert check could not read the database (${reason.slice(0, 200)}).`,
    '',
    'Nothing can be processed while the database is down; email waits in the mailbox and is picked up afterwards.',
    'This email repeats on every check until the database answers again.',
    '',
    'What to do: docs/runbooks/s1-email-operations.md, section 4 (incident playbook).',
  ].join('\n');
  for (const [index, to] of input.recipients.entries()) {
    await mail.send({
      to,
      subject: `[${input.deployment}] CRITICAL: database_unreachable`,
      text,
      messageId: alertMessageId('ops-alert-db', now, index, input.deployment),
    });
  }
  return { code: 'database_unreachable', emailed: true };
}

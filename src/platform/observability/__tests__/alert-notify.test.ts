import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { FakeMailSender } from '../../adapters/email/smtp-sender.ts';
import { resetDb, testDb } from '../../state/__tests__/test-db.ts';
import type { Db } from '../../state/db.ts';
import { notifyAlertCheckFailed, notifyAlerts } from '../alert-notify.ts';
import type { Alert } from '../metrics.ts';

let db: Db;
beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});
afterEach(async () => {
  await db.close();
});

const dlq: Alert = { code: 'dlq_unresolved', severity: 'critical', detail: '2 items in the dead-letter queue' };
const backlog: Alert = { code: 'hitl_backlog', severity: 'warn', detail: '12 decisions waiting' };
const t0 = new Date('2026-11-14T00:00:00Z');
const at = (minutes: number): Date => new Date(t0.getTime() + minutes * 60_000);
const recipients = ['ops@example.com', 'backup-ops@example.com'];

test('alert email: a new alert is sent once to every recipient, then stays quiet', async () => {
  const mail = new FakeMailSender();
  const first = await notifyAlerts(db, mail, { alerts: [dlq, backlog], recipients, deployment: 'tnt_x', now: t0 });
  assert.deepEqual(first, { newAlerts: ['dlq_unresolved', 'hitl_backlog'], reminders: [], resolved: [], emailed: true });
  assert.equal(mail.sent.length, 2);
  assert.deepEqual(mail.sent.map((m) => m.to), recipients);
  assert.equal(mail.sent[0]!.subject, '[tnt_x] CRITICAL: dlq_unresolved, hitl_backlog');
  assert.match(mail.sent[0]!.text, /NEW\n {2}CRITICAL {2}dlq_unresolved: 2 items/);

  // Every 15 minutes for the next five hours: nothing new to say.
  for (let minutes = 15; minutes < 6 * 60; minutes += 15) {
    const quiet = await notifyAlerts(db, mail, { alerts: [dlq, backlog], recipients, deployment: 'tnt_x', now: at(minutes) });
    assert.equal(quiet.emailed, false, `minute ${minutes}`);
  }
  assert.equal(mail.sent.length, 2);
});

test('alert email: a reminder after 6 hours, one "resolved" when it clears, and a fresh alert if it returns', async () => {
  const mail = new FakeMailSender();
  await notifyAlerts(db, mail, { alerts: [dlq], recipients: ['ops@example.com'], deployment: 'tnt_x', now: t0 });

  const reminder = await notifyAlerts(db, mail, { alerts: [dlq], recipients: ['ops@example.com'], deployment: 'tnt_x', now: at(6 * 60) });
  assert.deepEqual(reminder.reminders, ['dlq_unresolved']);
  assert.match(mail.sent[1]!.text, /STILL ACTIVE/);

  const cleared = await notifyAlerts(db, mail, { alerts: [], recipients: ['ops@example.com'], deployment: 'tnt_x', now: at(6 * 60 + 15) });
  assert.deepEqual(cleared.resolved, ['dlq_unresolved']);
  assert.equal(mail.sent[2]!.subject, '[tnt_x] resolved: dlq_unresolved');
  const again = await notifyAlerts(db, mail, { alerts: [], recipients: ['ops@example.com'], deployment: 'tnt_x', now: at(6 * 60 + 30) });
  assert.equal(again.emailed, false);

  const back = await notifyAlerts(db, mail, { alerts: [dlq], recipients: ['ops@example.com'], deployment: 'tnt_x', now: at(7 * 60) });
  assert.deepEqual(back.newAlerts, ['dlq_unresolved']);
  assert.equal(mail.sent.length, 4);
});

test('alert email: when SMTP fails nothing is marked as sent, so the next run tries again', async () => {
  await assert.rejects(
    notifyAlerts(db, new FakeMailSender('transient'), { alerts: [dlq], recipients: ['ops@example.com'], deployment: 'tnt_x', now: t0 }),
    /smtp unavailable/,
  );
  const state = await db.query('SELECT code FROM ops_alert_state');
  assert.equal(state.length, 0);

  const mail = new FakeMailSender();
  const retried = await notifyAlerts(db, mail, { alerts: [dlq], recipients: ['ops@example.com'], deployment: 'tnt_x', now: at(15) });
  assert.deepEqual(retried.newAlerts, ['dlq_unresolved']);
  assert.equal(mail.sent.length, 1);
});

test('alert email: no recipients is a configuration error, not silence', async () => {
  await assert.rejects(
    notifyAlerts(db, new FakeMailSender(), { alerts: [dlq], recipients: [], deployment: 'tnt_x', now: t0 }),
    /OPS_ALERT_EMAILS is empty/,
  );
});

test('alert email: a check that cannot read the database still reaches the operator', async () => {
  const mail = new FakeMailSender();
  const result = await notifyAlertCheckFailed(mail, {
    error: new Error('connect ECONNREFUSED 127.0.0.1:5433'),
    recipients,
    deployment: 'tnt_x',
    now: t0,
  });
  assert.deepEqual(result, { code: 'database_unreachable', emailed: true });
  assert.deepEqual(mail.sent.map((m) => m.to), recipients);
  assert.equal(mail.sent[0]!.subject, '[tnt_x] CRITICAL: database_unreachable');
  assert.match(mail.sent[0]!.text, /CRITICAL {2}database_unreachable: .*ECONNREFUSED/);
});

test('alert email: the Message-ID names no recipient, and no two emails share one', async () => {
  const mail = new FakeMailSender();
  await notifyAlerts(db, mail, { alerts: [dlq], recipients, deployment: 'tnt_x', now: t0 });
  await notifyAlerts(db, mail, { alerts: [dlq], recipients, deployment: 'tnt_x', now: at(6 * 60) });
  await notifyAlertCheckFailed(mail, { error: new Error('down'), recipients, deployment: 'tnt_x', now: t0 });
  const ids = mail.sent.map((m) => m.messageId);
  assert.equal(ids.length, 6);
  assert.equal(new Set(ids).size, 6);
  for (const id of ids) assert.match(id, /^<ops-alert(-db)?-\d+-\d+@tnt_x>$/);
});

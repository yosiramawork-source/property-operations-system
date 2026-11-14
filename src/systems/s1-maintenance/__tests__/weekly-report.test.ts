import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { FakeMailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { renderWeeklyReport, sendWeeklyReport, weeklyNumbers } from '../../../platform/observability/weekly-report.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { harness, loadEmail, seedProperty, testConfig } from './harness.ts';

const TENANT = 'tnt_weekly';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedProperty(db, TENANT, { id: 's1prp_1', label: 'Harbour View Apartments', unit: '4B', address: '12 Harbour Street' });
});

afterEach(async () => {
  await db.close();
});

test('weekly report: counts the week from the database, and the email carries exactly those numbers', async () => {
  const config = { ...testConfig(), tenantId: TENANT };
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const numbers = await weeklyNumbers(db, { tenantId: TENANT, to: new Date(Date.now() + 60_000) });
  assert.equal(numbers.kpi.received, 1);
  assert.equal(numbers.kpi.autoTriageRatio, 1);
  assert.equal(numbers.workOrdersCreated, 1);
  assert.deepEqual(numbers.firstReplyWithin120s, { within: 1, total: 1 });
  assert.equal(numbers.llm.calls, 1);
  assert.deepEqual(numbers.dlq, { createdInWindow: 0, unresolvedNow: 0 });

  const report = renderWeeklyReport(numbers, 'tnt_weekly');
  assert.match(report.subject, /^\[tnt_weekly\] weekly report tnt_weekly \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}$/);
  assert.match(report.text, /Requests received\s+1/);
  assert.match(report.text, /2\. Handled without a person\s+100\.0%\s+target >= 75%/);
  assert.match(report.text, /First reply within 120 s \(AC-5\)\s+1\/1 \(100\.0%\)/);
  assert.match(report.text, /4\. Monitoring time\s+not measured by the system/);

  const mail = new FakeMailSender();
  await sendWeeklyReport(mail, report, ['ops@example.com'], 'tnt_weekly', new Date());
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0]!.text, report.text);
});

test('weekly report: a request older than seven days is outside the window', async () => {
  const config = { ...testConfig(), tenantId: TENANT };
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();
  await db.query(`UPDATE s1_requests SET opened_at = now() - interval '8 days' WHERE tenant_id = $1`, [TENANT]);

  const numbers = await weeklyNumbers(db, { tenantId: TENANT, to: new Date() });
  assert.equal(numbers.kpi.received, 0);
  const report = renderWeeklyReport(numbers, 'tnt_weekly');
  assert.match(report.text, /2\. Handled without a person\s+n\/a/);
  assert.match(report.text, /First reply within 120 s \(AC-5\)\s+n\/a/);
});

test('weekly report: no recipients is refused', async () => {
  await assert.rejects(
    sendWeeklyReport(new FakeMailSender(), { subject: 's', text: 't' }, [], 'tnt_weekly', new Date()),
    /OPS_ALERT_EMAILS is empty/,
  );
});

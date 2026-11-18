import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { checkAlerts, kpi } from '../metrics.ts';
import { ingestEmail } from '../../../systems/s1-maintenance/steps/ingest-email.ts';
import { extractionJson, harness, loadEmail, seedProperty, testConfig } from '../../../systems/s1-maintenance/__tests__/harness.ts';

const TENANT = 'tnt_metrics';
let db: Db;

afterEach(async () => {
  await db.close();
});

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedProperty(db, TENANT, {
    id: 's1prp_1',
    label: 'Harbour View Apartments',
    unit: '4B',
    address: '12 Harbour Street',
  });
});

async function runOne(): Promise<void> {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();
}

test('kpi: counts a single clean request without inventing numbers', async () => {
  await runOne();
  const metrics = await kpi(db, {
    tenantId: TENANT,
    from: new Date(Date.now() - 3600_000),
    to: new Date(Date.now() + 3600_000),
  });
  assert.equal(metrics.received, 1);
  assert.equal(metrics.autoTriageRatio, 1);
  assert.equal(metrics.needsInfoRatio, 0);
  assert.equal(metrics.hitlOpen, 0);
  assert.equal(metrics.duplicatesPrevented, 0);
  assert.ok(metrics.firstResponseP95Seconds !== null && metrics.firstResponseP95Seconds >= 0);
  assert.equal(metrics.resolutionMedianHours, null);
});

test('kpi: an empty window reports zeros, not NaN', async () => {
  const metrics = await kpi(db, {
    tenantId: TENANT,
    from: new Date(Date.now() - 1000),
    to: new Date(Date.now() - 500),
  });
  assert.equal(metrics.received, 0);
  assert.equal(metrics.autoTriageRatio, 0);
  assert.equal(metrics.needsInfoRatio, 0);
  assert.equal(metrics.touchesPerRequest, 0);
});

test('alerts: a healthy tenant produces no critical alerts', async () => {
  await runOne();
  const alerts = await checkAlerts(db);
  assert.deepEqual(alerts.filter((alert) => alert.severity === 'critical'), []);
});

test('alerts: an empty property master is critical', async () => {
  await db.query('UPDATE s1_properties SET is_active = false WHERE tenant_id = $1', [TENANT]);
  const alerts = await checkAlerts(db);
  assert.ok(alerts.some((alert) => alert.code === 'master_property_empty'));
});

test('alerts: an emergency without a reply after five minutes is critical', async () => {
  await runOne();
  await db.query(
    `UPDATE s1_requests
        SET urgency = 'emergency', first_response_at = NULL, opened_at = now() - interval '10 minutes'
      WHERE tenant_id = $1`,
    [TENANT],
  );
  const alerts = await checkAlerts(db);
  assert.ok(alerts.some((alert) => alert.code === 'emergency_unanswered'));
});

test('alerts: a HITL backlog older than four hours is reported', async () => {
  await runOne();
  for (let index = 0; index < 11; index += 1) {
    await db.query(
      `INSERT INTO workflow_runs (id, tenant_id, system_key, status)
       VALUES ($1, $2, 's1-maintenance', 'NEEDS_HUMAN')`,
      [`run_test_${index}`, TENANT],
    );
    await db.query(
      `INSERT INTO hitl_tasks (id, tenant_id, run_id, reason, summary, proposed, expires_at, created_at)
       VALUES ($1,$2,$3,'low_confidence','x','{}', now() + interval '1 day', now() - interval '5 hours')`,
      [`hitl_test_${index}`, TENANT, `run_test_${index}`],
    );
  }
  const alerts = await checkAlerts(db);
  assert.ok(alerts.some((alert) => alert.code === 'hitl_backlog'));
});

test('alerts: work waiting with a stale worker is critical', async () => {
  await runOne();
  await db.query(`UPDATE worker_heartbeats SET last_seen_at = now() - interval '10 minutes'`);
  await db.query(
    `INSERT INTO workflow_runs (id, tenant_id, system_key, status, created_at)
     VALUES ('run_stale', $1, 's1-maintenance', 'RECEIVED', now() - interval '3 minutes')`,
    [TENANT],
  );
  const alerts = await checkAlerts(db);
  const stale = alerts.find((alert) => alert.code === 'worker_stale');
  assert.ok(stale);
  assert.equal(stale.severity, 'critical');
});

test('alerts: a fresh heartbeat suppresses the stale-worker alert', async () => {
  await runOne();
  await db.query(
    `INSERT INTO workflow_runs (id, tenant_id, system_key, status, created_at)
     VALUES ('run_waiting', $1, 's1-maintenance', 'RECEIVED', now() - interval '3 minutes')`,
    [TENANT],
  );
  const alerts = await checkAlerts(db);
  assert.equal(alerts.some((alert) => alert.code === 'worker_stale'), false);
});

test('alerts: a run in the DLQ is critical until it is replayed or resolved', async () => {
  await runOne();
  await db.query(
    `INSERT INTO dlq_items (id, tenant_id, failure_class, payload, reason)
     VALUES ('dlq_probe', $1, 'permanent', '{}'::jsonb, 'step exploded')`,
    [TENANT],
  );
  const alert = (await checkAlerts(db)).find((candidate) => candidate.code === 'dlq_unresolved');
  assert.ok(alert);
  assert.equal(alert.severity, 'critical');

  await db.query(`UPDATE dlq_items SET resolved_at = now() WHERE id = 'dlq_probe'`);
  assert.equal((await checkAlerts(db)).some((candidate) => candidate.code === 'dlq_unresolved'), false);
});

test('alerts: a mailbox that keeps failing is critical, a quiet one is not', async () => {
  const now = new Date('2026-11-18T10:00:00Z');
  await db.query(
    `INSERT INTO mail_poller_status (mailbox, last_attempt_at, last_success_at, last_error) VALUES
       ('imap:ok@example.com',     $1::timestamptz - interval '20 seconds', $1::timestamptz - interval '20 seconds', NULL),
       ('imap:broken@example.com', $1::timestamptz - interval '30 seconds', $1::timestamptz - interval '25 minutes', 'Command failed: Invalid credentials (Failure)'),
       ('imap:never@example.com',  $1::timestamptz - interval '30 seconds', NULL, 'Command failed')`,
    [now],
  );
  const alerts = (await checkAlerts(db, now)).filter((a) => a.code === 'mailbox_unreachable');
  assert.equal(alerts.length, 2);
  assert.match(alerts[0]!.detail, /broken@example.com could not be read for 25 min; last error: Command failed: Invalid credentials/);
  assert.match(alerts[1]!.detail, /never@example.com could not be read for ever/);
  assert.equal(alerts[0]!.severity, 'critical');
});

test('alerts: a mailbox nobody has tried to read for ten minutes means the poller is gone', async () => {
  const now = new Date('2026-11-18T10:00:00Z');
  await db.query(
    `INSERT INTO mail_poller_status (mailbox, last_attempt_at, last_success_at) VALUES ('imap:ok@example.com', $1::timestamptz - interval '12 minutes', $1::timestamptz - interval '12 minutes')`,
    [now],
  );
  const codes = (await checkAlerts(db, now)).map((a) => a.code);
  assert.ok(codes.includes('poller_stale'));
  assert.ok(!codes.includes('mailbox_unreachable'), 'one alert per cause');
});

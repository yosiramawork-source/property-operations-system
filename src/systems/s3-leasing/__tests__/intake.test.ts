import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { PORTAL, S1_ADDRESS, S3_ADDRESS, leasingEmail, portalEmail, s3Harness, s3TestConfig, seedS3 } from './harness.ts';

const TENANT = 'tnt_s3intake';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedS3(db, TENANT);
});
afterEach(async () => {
  await db.close();
});

const harness = () => s3Harness(db, s3TestConfig(TENANT), new FakeLlmProvider([]));

async function count(sql: string): Promise<number> {
  const rows = await db.query<{ n: string }>(sql, [TENANT]);
  return Number(rows[0]!.n);
}

test('intake: the same email five times is one event, one run, one inquiry (AC-1, AC-7)', async () => {
  const h = harness();
  const email = leasingEmail({ messageId: 'same.five@mail.example' });
  const outcomes = [];
  for (let i = 0; i < 5; i += 1) outcomes.push(await h.send(email));
  assert.deepEqual(
    outcomes.map((o) => (o.kind === 'routed' ? o.results.map((r) => `${r.systemKey}:${r.result.kind}`).join() : o.kind)),
    ['s3-leasing:created', 's3-leasing:duplicate', 's3-leasing:duplicate', 's3-leasing:duplicate', 's3-leasing:duplicate'],
  );
  assert.equal(await count(`SELECT count(*)::text AS n FROM events WHERE tenant_id = $1 AND type = 'leasing.inquiry.received'`), 1);
  assert.equal(await count(`SELECT count(*)::text AS n FROM workflow_runs WHERE tenant_id = $1 AND system_key = 's3-leasing'`), 1);
  const rows = await db.query<{ source_external_id: string; status: string; channel: string; from_address: string }>(
    'SELECT source_external_id, status, channel, from_address FROM s3_inquiries WHERE tenant_id = $1',
    [TENANT],
  );
  assert.deepEqual(rows, [{ source_external_id: 'same.five@mail.example#leasing', status: 'received', channel: 'direct', from_address: 'jordan.lee@example.com' }]);
  const timeline = await db.query<{ event_type: string }>('SELECT event_type FROM s3_lead_events WHERE tenant_id = $1', [TENANT]);
  assert.deepEqual(timeline.map((t) => t.event_type), ['received']);
});

test('intake: an email to S1 and S3 at once is taken by both, once each; S1 alone never becomes a lead', async () => {
  const h = harness();
  const both = leasingEmail({ to: [S1_ADDRESS, S3_ADDRESS], messageId: 'both.addresses@mail.example' });
  const first = await h.send(both);
  assert.equal(first.kind, 'routed');
  assert.deepEqual(first.kind === 'routed' ? first.results.map((r) => `${r.systemKey}:${r.result.kind}`) : [], ['s1-maintenance:created', 's3-leasing:created']);
  const again = await h.send(both);
  assert.deepEqual(again.kind === 'routed' ? again.results.map((r) => `${r.systemKey}:${r.result.kind}`) : [], ['s1-maintenance:duplicate', 's3-leasing:duplicate']);

  await h.send(leasingEmail({ to: [S1_ADDRESS], messageId: 's1.only@mail.example' }));
  await h.send(leasingEmail({ to: [S3_ADDRESS], messageId: 's3.only@mail.example' }));
  assert.equal(await count('SELECT count(*)::text AS n FROM s3_inquiries WHERE tenant_id = $1'), 2, 'the S1-only email is not an inquiry');
  assert.equal(
    await count(`SELECT count(*)::text AS n FROM events WHERE tenant_id = $1 AND type = 'maintenance.request.received'`),
    2,
    'the S3-only email is not a maintenance request',
  );
});

test('intake: attachments are listed, never stored (S3-A8)', async () => {
  const h = harness();
  const dir = path.join(h.config.mail.attachmentDir, TENANT);
  await rm(dir, { recursive: true, force: true });
  const content = Buffer.from('%PDF-1.4 payslip');
  await h.send(
    leasingEmail({
      attachments: [{ filename: 'payslip.pdf', mimeType: 'application/pdf', bytes: content.length, checksumSha256: 'x'.repeat(64), content }],
    }),
  );
  const rows = await db.query<{ attachments_meta: unknown }>('SELECT attachments_meta FROM s3_inquiries WHERE tenant_id = $1', [TENANT]);
  assert.deepEqual(rows[0]!.attachments_meta, [{ filename: 'payslip.pdf', mime_type: 'application/pdf', bytes: content.length }]);
  assert.ok(!existsSync(dir) || readdirSync(dir).length === 0, 'no file was written for S3');
});

test('intake: a registered portal is the portal channel with its Reply-To kept; anyone else is direct', async () => {
  const h = harness();
  await h.send(portalEmail({ messageId: 'portal.1@portal.example' }));
  await h.send(leasingEmail({ from: 'Someone@Example.com', replyTo: ['other@example.com'], messageId: 'direct.1@mail.example' }));
  await h.send(portalEmail({ from: 'alerts@unknown-portal.example', messageId: 'portal.2@portal.example' }));
  const rows = await db.query<{ message_id: string; channel: string; portal_key: string | null; from_address: string; reply_to_addresses: string[] }>(
    'SELECT message_id, channel, portal_key, from_address, reply_to_addresses FROM s3_inquiries WHERE tenant_id = $1 ORDER BY created_at',
    [TENANT],
  );
  assert.deepEqual(rows, [
    { message_id: 'portal.1@portal.example', channel: 'portal', portal_key: 'sim_portal', from_address: PORTAL, reply_to_addresses: ['sam.taylor@example.com'] },
    { message_id: 'direct.1@mail.example', channel: 'direct', portal_key: null, from_address: 'someone@example.com', reply_to_addresses: ['other@example.com'] },
    { message_id: 'portal.2@portal.example', channel: 'direct', portal_key: null, from_address: 'alerts@unknown-portal.example', reply_to_addresses: ['sam.taylor@example.com'] },
  ]);
});

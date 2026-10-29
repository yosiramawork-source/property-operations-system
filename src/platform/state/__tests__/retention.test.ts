import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { applyRetention } from '../retention.ts';
import { resetDb, seedTenant, testDb } from './test-db.ts';
import type { Db } from '../db.ts';

const TENANT = 'tnt_retention';
const ATTACHMENT_DIR = path.join(process.cwd(), 'tmp', 'retention-test');

let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT });
  await mkdir(path.join(ATTACHMENT_DIR, TENANT), { recursive: true });
});

afterEach(async () => {
  await db.close();
});

async function seedEvent(daysAgo: number): Promise<string> {
  const rows = await db.query<{ id: string }>(
    `INSERT INTO events (id, tenant_id, source, type, external_id, received_at, payload, raw_payload)
     VALUES ($1,$2,'email','maintenance.request.received',$3, now() - ($4 || ' days')::interval,
             '{}'::jsonb, '{"text":"secret"}'::jsonb)
     RETURNING id`,
    [`evt_ret_${daysAgo}_${Math.random().toString(36).slice(2, 8)}`, TENANT, `msg-${daysAgo}-${Math.random()}`, String(daysAgo)],
  );
  return rows[0]!.id;
}

async function seedOldAttachment(): Promise<{ requestId: string; file: string }> {
  const property = await db.query<{ id: string }>(
    `INSERT INTO s1_properties (id, tenant_id, source, label, normalized_address)
     VALUES ('s1prp_ret', $1, 'manual', 'Retention Court', 'retention court') RETURNING id`,
    [TENANT],
  );
  const request = await db.query<{ id: string }>(
    `INSERT INTO s1_requests (id, tenant_id, reference_code, issue_category, urgency, urgency_source,
                              description_raw, description_normalized, status, opened_at)
     VALUES ('s1req_ret', $1, 'MR-2026-9001', 'plumbing', 'routine', 'model', 'old', 'old',
             'closed', now() - interval '120 days') RETURNING id`,
    [TENANT],
  );
  const file = path.join(ATTACHMENT_DIR, TENANT, 'old.png');
  await writeFile(file, 'binary');
  await db.query(
    `INSERT INTO s1_attachments (id, tenant_id, request_id, kind, storage_ref, mime_type, bytes, checksum_sha256)
     VALUES ('s1att_ret', $1, $2, 'image', $3, 'image/png', 6, 'abc123')`,
    [TENANT, request[0]!.id, file.replace(/\\/g, '/')],
  );
  assert.ok(property[0]!.id);
  return { requestId: request[0]!.id, file };
}

test('retention: dry run reports but deletes nothing', async () => {
  await seedEvent(100);
  const result = await applyRetention(db, {
    rawPayloadDays: 90,
    attachmentDays: 90,
    attachmentDir: ATTACHMENT_DIR,
    includeAttachments: false,
    apply: false,
  });
  assert.equal(result.dryRun, true);
  assert.equal(result.eventsCleared, 1);
  const rows = await db.query<{ raw_payload: unknown }>('SELECT raw_payload FROM events');
  assert.notEqual(rows[0]!.raw_payload, null);
});

test('retention: applying nulls the raw payload but keeps the event row', async () => {
  await seedEvent(100);
  await seedEvent(10);
  const result = await applyRetention(db, {
    rawPayloadDays: 90,
    attachmentDays: 90,
    attachmentDir: ATTACHMENT_DIR,
    includeAttachments: false,
    apply: true,
  });
  assert.equal(result.eventsCleared, 1);

  const rows = await db.query<{ raw_payload: unknown }>('SELECT raw_payload FROM events ORDER BY received_at');
  assert.equal(rows.length, 2, 'history is not deleted, only its payload');
  assert.equal(rows[0]!.raw_payload, null);
  assert.ok(rows[1]!.raw_payload);
});

test('retention: old attachments lose both the file and the row', async () => {
  const seeded = await seedOldAttachment();
  const result = await applyRetention(db, {
    rawPayloadDays: 90,
    attachmentDays: 90,
    attachmentDir: ATTACHMENT_DIR,
    includeAttachments: true,
    apply: true,
  });
  assert.equal(result.attachmentsDeleted, 1);
  assert.equal(result.filesDeleted, 1);
  await assert.rejects(() => stat(seeded.file));
  const rows = await db.query('SELECT id FROM s1_attachments');
  assert.equal(rows.length, 0);
});

test('retention: a reference outside the attachment root is never followed', async () => {
  const property = await db.query<{ id: string }>(
    `INSERT INTO s1_properties (id, tenant_id, source, label, normalized_address)
     VALUES ('s1prp_out', $1, 'manual', 'Outside', 'outside') RETURNING id`,
    [TENANT],
  );
  assert.ok(property[0]);
  await db.query(
    `INSERT INTO s1_requests (id, tenant_id, reference_code, issue_category, urgency, urgency_source,
                              description_raw, description_normalized, status, opened_at)
     VALUES ('s1req_out', $1, 'MR-2026-9002', 'plumbing', 'routine', 'model', 'old', 'old',
             'closed', now() - interval '120 days')`,
    [TENANT],
  );
  const outside = path.join(process.cwd(), 'tmp', 'outside-secret.txt');
  await writeFile(outside, 'do not delete');
  await db.query(
    `INSERT INTO s1_attachments (id, tenant_id, request_id, kind, storage_ref, mime_type, bytes, checksum_sha256)
     VALUES ('s1att_out', $1, 's1req_out', 'other', $2, 'text/plain', 5, 'outside')`,
    [TENANT, outside.replace(/\\/g, '/')],
  );

  await applyRetention(db, {
    rawPayloadDays: 90,
    attachmentDays: 90,
    attachmentDir: ATTACHMENT_DIR,
    includeAttachments: true,
    apply: true,
  });

  assert.equal((await readFile(outside, 'utf8')), 'do not delete');
});

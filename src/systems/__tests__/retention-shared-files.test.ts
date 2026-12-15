import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { applyRetention } from '../../platform/state/retention.ts';
import { resetDb, testDb } from '../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../platform/state/db.ts';
import { applyS2Retention } from '../s2-invoices/report.ts';
import { applyS4Retention } from '../s4-procurement/report.ts';
import { seedS4 } from '../s4-procurement/__tests__/harness.ts';

/**
 * One PDF sent to several addresses is one stored file (named by its
 * checksum). Whichever system's retention comes first must leave it for the
 * others; the last one to let go deletes it. Found while preparing the server
 * (15 December 2026): S1 and S2 used to delete it at once.
 */

const TENANT = 'tnt_shared';
const DIR = path.join(process.cwd(), 'tmp', 'retention-shared');
const DAY = 86_400_000;
const file = path.join(DIR, TENANT, `${'a'.repeat(64)}.pdf`);
const ref = file.replace(/\\/g, '/');
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedS4(db, TENANT);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '%PDF-1.4 the same document');
});
afterEach(async () => {
  await db.close();
});

async function inS1(daysAgo: number, id = 'a'): Promise<void> {
  await db.query(
    `INSERT INTO s1_requests (id, tenant_id, channel, reference_code, issue_category, urgency, urgency_source, description_raw, status, opened_at)
     VALUES ($1,$2,'manual',$3,'plumbing','routine','none','old','closed', now() - $4 * interval '1 day')`,
    [`s1req_${id}`, TENANT, `MR-2026-90${id === 'a' ? '01' : '02'}`, daysAgo],
  );
  await db.query(
    `INSERT INTO s1_attachments (id, tenant_id, request_id, kind, storage_ref, mime_type, bytes, checksum_sha256) VALUES ($1,$2,$3,'pdf',$4,'application/pdf',26,$5)`,
    [`s1att_${id}`, TENANT, `s1req_${id}`, ref, `sum-${id}`],
  );
}

async function inS2(daysAgo: number): Promise<void> {
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, status) VALUES ('run_s2', $1, 's2-invoices', 'COMPLETED')`, [TENANT]);
  await db.query(
    `INSERT INTO s2_invoices (id, tenant_id, run_id, source_external_id, status, created_at) VALUES ('s2inv_a', $1, 'run_s2', 'mail-1', 'needs_review', now() - $2 * interval '1 day')`,
    [TENANT, daysAgo],
  );
  await db.query(
    `INSERT INTO s2_invoice_documents (id, tenant_id, invoice_id, kind, is_invoice_source, filename, mime_type, bytes, checksum_sha256, storage_ref, text_status, extracted_text)
     VALUES ('s2doc_a', $1, 's2inv_a', 'pdf', true, 'doc.pdf', 'application/pdf', 26, 'sum', $2, 'ok', 'text')`,
    [TENANT, ref],
  );
}

async function inS4(daysAgo: number): Promise<void> {
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, status) VALUES ('run_s4', $1, 's4-procurement', 'REJECTED')`, [TENANT]);
  await db.query(
    `INSERT INTO s4_messages (id, tenant_id, run_id, source_external_id, from_address, subject, body_text, status, resolution, decided_by, received_at, processed_at)
     VALUES ('s4msg_a', $1, 'run_s4', 'mail-1', 'vendor@example.com', 'Quote', 'text', 'dismissed', 'not_related', 'ops', now() - $2 * interval '1 day', now())`,
    [TENANT, daysAgo],
  );
  await db.query(
    `INSERT INTO s4_message_documents (id, tenant_id, message_id, filename, bytes, sha256, storage_path, text_status, extracted_text) VALUES ('s4doc_a', $1, 's4msg_a', 'doc.pdf', 26, 'sum', $2, 'ok', 'text')`,
    [TENANT, ref],
  );
}

const s1 = (now: Date) => applyRetention(db, { rawPayloadDays: 90, attachmentDays: 90, attachmentDir: DIR, includeAttachments: true, apply: true, now });
const s2 = (now: Date) => applyS2Retention(db, { apply: true, attachmentDir: DIR, now });
const s4 = (now: Date) => applyS4Retention(db, { apply: true, attachmentDir: DIR, now });

test('retention: S2 lets go of an invoice PDF that S4 still needs, and the file stays until S4 is done', async () => {
  await inS2(100);
  await inS4(100);
  const now = new Date();
  assert.deepEqual(await applyS2Retention(db, { apply: false, attachmentDir: DIR, now }), { documentsCleared: 1, filesDeleted: 0, filesKeptShared: 0 });
  assert.deepEqual(await s2(now), { documentsCleared: 1, filesDeleted: 0, filesKeptShared: 1 });
  const [row] = await db.query<{ storage_ref: string | null; extracted_text: string | null }>(`SELECT storage_ref, extracted_text FROM s2_invoice_documents WHERE id = 's2doc_a'`);
  assert.deepEqual(row, { storage_ref: null, extracted_text: null }, "S2's own copy of the data is gone on time");
  assert.ok(existsSync(file));

  const done = await s4(new Date(now.getTime() + 100 * DAY));
  assert.equal(done.filesDeleted, 1, 'the last one to let go deletes the file');
  assert.ok(!existsSync(file));
});

test('retention: S1 keeps the file while S2 or a newer S1 request points to it', async () => {
  await inS1(100);
  await inS1(10, 'b');
  await inS2(10);
  const now = new Date();
  const first = await s1(now);
  assert.deepEqual([first.attachmentsDeleted, first.filesDeleted, first.filesKeptShared], [1, 0, 1]);
  assert.ok(existsSync(file));

  const later = new Date(now.getTime() + 90 * DAY);
  const second = await s1(later);
  assert.deepEqual([second.attachmentsDeleted, second.filesDeleted, second.filesKeptShared], [1, 0, 1], 'S2 still points to it');
  assert.deepEqual(await s2(later), { documentsCleared: 1, filesDeleted: 1, filesKeptShared: 0 });
  assert.ok(!existsSync(file));
});

test('retention: a file only S2 knows is deleted as before', async () => {
  await inS2(100);
  assert.deepEqual(await s2(new Date()), { documentsCleared: 1, filesDeleted: 1, filesKeptShared: 0 });
  assert.ok(!existsSync(file));
});

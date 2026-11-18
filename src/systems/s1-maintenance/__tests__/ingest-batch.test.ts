import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { ingestBatch, ingestEmail } from '../steps/ingest-email.ts';
import { loadEmail, testConfig } from './harness.ts';

const TENANT = 'tnt_batch';
let db: Db;

afterEach(async () => {
  await db.close();
});

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
});

test('intake: one message that cannot be ingested does not block the ones behind it', async () => {
  const config = testConfig();

  const broken = await loadEmail('01-plain.eml');
  broken.messageId = 'broken.0001@mail.example.com';
  // An attachment with no content cannot be stored, so ingest throws for this message.
  broken.attachments = [
    { filename: 'photo.jpg', mimeType: 'image/jpeg', bytes: 10, checksumSha256: 'abc', content: undefined as never },
  ];
  const healthy = await loadEmail('01-plain.eml');

  const outcomes = await ingestBatch({ db, config }, [broken, healthy]);

  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[0]!.ok, false);
  assert.equal(outcomes[1]!.ok, true);
  assert.equal(outcomes[1]!.ok && outcomes[1]!.result.kind, 'created');

  const events = await db.query<{ external_id: string }>('SELECT external_id FROM events WHERE tenant_id = $1', [TENANT]);
  assert.deepEqual(events.map((row) => row.external_id), [healthy.messageId]);
});

test('intake: a message offered again is recognised before anything is written', async () => {
  const config = testConfig();
  const email = await loadEmail('06-attachment.eml');
  const first = await ingestEmail({ db, config }, email);
  assert.equal(first.kind, 'created');

  // Same message handed out again (poller restart): content is gone, and it must not matter.
  const again = await loadEmail('06-attachment.eml');
  again.attachments = again.attachments.map((attachment) => ({ ...attachment, content: undefined as never }));
  const second = await ingestEmail({ db, config }, again);
  assert.equal(second.kind, 'duplicate');

  const runs = await db.query('SELECT id FROM workflow_runs WHERE tenant_id = $1', [TENANT]);
  assert.equal(runs.length, 1);
});

test('intake: an attachment over the limit is named, not stored, and the email still becomes a request', async () => {
  const config = testConfig({ MAX_ATTACHMENT_BYTES: '10' });
  const email = await loadEmail('06-attachment.eml');
  const result = await ingestEmail({ db, config }, email);
  assert.equal(result.kind, 'created');

  const events = await db.query<{ payload: { attachments: unknown[]; attachments_not_stored?: { filename: string; bytes: number }[] } }>(
    'SELECT payload FROM events WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(events[0]!.payload.attachments.length, 0);
  assert.deepEqual(events[0]!.payload.attachments_not_stored?.map((a) => a.filename), ['heater.png']);
});

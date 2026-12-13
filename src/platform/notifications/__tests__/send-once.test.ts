import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { FakeMailSender } from '../../adapters/email/smtp-sender.ts';
import { parseEml } from '../../adapters/email/normalize.ts';
import { loadConfig, type Config } from '../../config.ts';
import type { Db } from '../../state/db.ts';
import { resetDb, seedTenant, testDb, TEST_DATABASE_URL } from '../../state/__tests__/test-db.ts';
import { defineNotificationTable, findNotificationsByMessageIds, reserveNotification, sendOnce } from '../send-once.ts';
import { TransientError } from '../../../shared/errors.ts';

/**
 * A second system's notification table, made only for this test: the platform's
 * send-once must work for any declared table with the core columns, not just
 * S1's (ADR-0014 item 1).
 */
const TEST_TABLE = defineNotificationTable({
  table: 's9_notifications',
  ownerColumn: 'thing_id',
  idPrefix: 's9ntf',
  extraColumns: ['note'],
});

let db: Db;
const config: Config = loadConfig({
  DATABASE_URL: TEST_DATABASE_URL,
  TENANT_ID: 'tnt_send',
  INTERNAL_API_TOKEN: 'test-token',
  SMTP_HOST: 'localhost',
  SMTP_FROM: 'ops@example.com',
  SELF_ADDRESSES: 'ops@example.com',
});

before(async () => {
  db = await testDb();
  await db.query(`CREATE TABLE IF NOT EXISTS s9_notifications (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    thing_id TEXT NOT NULL,
    note TEXT,
    template_key TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'email',
    to_ref TEXT NOT NULL,
    status TEXT NOT NULL,
    provider_message_id TEXT,
    error TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, thing_id, template_key, to_ref))`);
});
after(async () => {
  await db.query('DROP TABLE IF EXISTS s9_notifications');
  await db.close();
});
beforeEach(async () => {
  await resetDb(db);
  await seedTenant(db, { id: 'tnt_send' });
});

const input = {
  tenantId: 'tnt_send',
  ownerId: 'thing_1',
  templateKey: 'hello',
  to: ' Person@Example.com ',
  content: { subject: 'Hello', text: 'Hi.', inReplyTo: '<x@y>', references: ['<x@y>'], replyTo: 'ops+other@example.com' },
  extra: { note: 'first' },
};

test('send-once, second table: sends once, a repeat is skipped, the Reply-To goes out', async () => {
  const mail = new FakeMailSender();
  const first = await sendOnce({ db, config, mail }, TEST_TABLE, input);
  const again = await sendOnce({ db, config, mail }, TEST_TABLE, input);
  assert.equal(first.status, 'sent');
  assert.equal(again.status, 'skipped_duplicate');
  assert.equal(again.notificationId, first.notificationId);
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0]!.to, 'person@example.com');
  assert.equal(mail.sent[0]!.replyTo, 'ops+other@example.com');
  assert.equal(mail.sent[0]!.messageId, `<${first.messageId}>`);
  const rows = await db.query<{ status: string; note: string; provider_message_id: string }>('SELECT status, note, provider_message_id FROM s9_notifications');
  assert.deepEqual(rows, [{ status: 'sent', note: 'first', provider_message_id: first.messageId }]);
});

test('send-once, second table: a failed send is retried on the same row; a rejected recipient is not retried', async () => {
  await assert.rejects(sendOnce({ db, config, mail: new FakeMailSender('transient') }, TEST_TABLE, input), TransientError);
  const failed = await db.query<{ id: string; status: string }>('SELECT id, status FROM s9_notifications');
  assert.deepEqual(failed.map((r) => r.status), ['failed']);
  const retried = await sendOnce({ db, config, mail: new FakeMailSender() }, TEST_TABLE, input);
  assert.equal(retried.notificationId, failed[0]!.id, 'the retry reuses the reserved row');
  assert.equal(retried.status, 'sent');

  const bounced = await sendOnce({ db, config, mail: new FakeMailSender('undeliverable') }, TEST_TABLE, { ...input, ownerId: 'thing_2' });
  assert.equal(bounced.status, 'undeliverable');
  const count = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM s9_notifications WHERE status = 'undeliverable'");
  assert.equal(count[0]!.n, '1');
});

test('send-once: no Reply-To unless asked; our own address and undeclared tables are refused', async () => {
  const mail = new FakeMailSender();
  await sendOnce({ db, config, mail }, TEST_TABLE, { ...input, content: { subject: 's', text: 't' } });
  assert.equal(mail.sent[0]!.replyTo, undefined);
  await assert.rejects(sendOnce({ db, config, mail }, TEST_TABLE, { ...input, to: 'OPS@example.com' }), /our own address/);
  const forged = { table: 's9_notifications', ownerColumn: 'thing_id', idPrefix: 's9ntf', extraColumns: [] };
  await assert.rejects(reserveNotification(db, forged, input), /not declared/);
  await assert.rejects(reserveNotification(db, TEST_TABLE, { ...input, extra: { status: 'sent' } }), /no reservable column/);
  assert.throws(() => defineNotificationTable({ table: 'tenants; DROP TABLE x', ownerColumn: 'id', idPrefix: 'x' }));
  assert.throws(() => defineNotificationTable({ table: 's9_notifications', ownerColumn: 'id = id OR 1', idPrefix: 'x' }));
});

test('normalize: Reply-To is read as a lower-case list', async () => {
  const raw = Buffer.from(
    [
      'From: Listing Portal <alerts@portal.example>',
      'Reply-To: Jordan Lee <Jordan.Lee@Example.com>, second@example.com',
      'To: box+leasing@example.com',
      'Subject: New inquiry',
      'Message-ID: <portal-1@portal.example>',
      '',
      'Name: Jordan Lee',
    ].join('\r\n'),
  );
  const email = await parseEml(raw);
  assert.deepEqual(email.replyTo, ['jordan.lee@example.com', 'second@example.com']);
  const plain = await parseEml(Buffer.from('From: a@example.com\r\nTo: b@example.com\r\nMessage-ID: <p@x>\r\n\r\nhi'));
  assert.deepEqual(plain.replyTo, []);
});

test('send-once: a system may send from its own address (ADR-0018 item 4); without one, SMTP_FROM stays', async () => {
  const mail = new FakeMailSender();
  await sendOnce({ db, config, mail }, TEST_TABLE, { ...input, content: { ...input.content, from: 'ops+procurement@example.com' } });
  await sendOnce({ db, config, mail }, TEST_TABLE, { ...input, ownerId: 'thing_2' });
  assert.equal(mail.sent[0]!.from, 'ops+procurement@example.com');
  assert.equal(mail.sent[1]!.from, undefined, 'the SMTP sender then uses SMTP_FROM');
});

test('send-once: a sent notification is found by the Message-ID an answer carries, newest first (ADR-0017 item 6)', async () => {
  const mail = new FakeMailSender();
  const first = await sendOnce({ db, config, mail }, TEST_TABLE, input);
  const second = await sendOnce({ db, config, mail }, TEST_TABLE, { ...input, ownerId: 'thing_2', extra: { note: 'second' } });
  await db.query(`UPDATE s9_notifications SET created_at = now() - interval '1 hour' WHERE id = $1`, [first.notificationId]);
  const found = await findNotificationsByMessageIds(db, TEST_TABLE, 'tnt_send', [first.messageId!, second.messageId!, 'unknown@x']);
  assert.deepEqual(found.map((row) => [row.ownerId, row.extra['note'], row.templateKey]), [['thing_2', 'second', 'hello'], ['thing_1', 'first', 'hello']]);
  assert.deepEqual(await findNotificationsByMessageIds(db, TEST_TABLE, 'tnt_other', [first.messageId!]), [], 'another tenant sees nothing');
  assert.deepEqual(await findNotificationsByMessageIds(db, TEST_TABLE, 'tnt_send', []), []);
  const forged = { table: 's9_notifications', ownerColumn: 'thing_id', idPrefix: 's9ntf', extraColumns: [] };
  await assert.rejects(findNotificationsByMessageIds(db, forged, 'tnt_send', [first.messageId!]), /not declared/);
});

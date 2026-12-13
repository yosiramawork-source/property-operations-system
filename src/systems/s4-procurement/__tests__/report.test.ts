import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { linesToPdf } from '../../../dev/pdf-writer.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { loadS4Config } from '../domain/config.ts';
import { applyS4Retention, renderS4Weekly, s4Metrics, s4WeeklyNumbers } from '../report.ts';
import { answerPo, approvePo, cancelRfq, currentListVersion, selectQuote, type Actor } from '../state/orders.ts';
import { BUDI, COOLAIR, SPARK, attachment, copyingModel, flow, openRfq, quoteText, vendorEmail } from './flow.ts';
import { s4TestConfig } from './harness.ts';

const TENANT = 'tnt_s4report';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});

afterEach(async () => {
  await db.close();
});

const SARI: Actor = { tokenId: 'tok_sari', actorId: 'Sari (tok_sari)', role: 'coordinator' };
const ANA: Actor = { tokenId: 'tok_ana', actorId: 'Ana (tok_ana)', role: 'admin' };
const DAY = 86_400_000;

test('weekly section and metrics from one full request: SIMULATION label, no savings, not-cheapest reason listed', async () => {
  const opened = await openRfq(db, TENANT);
  const h = flow(db, TENANT, copyingModel());
  await h.send(vendorEmail({ from: BUDI, inReplyTo: opened.invites[BUDI]!.messageId, text: quoteText('450.00') }));
  await h.send(vendorEmail({ from: SPARK, inReplyTo: opened.invites[SPARK]!.messageId, text: quoteText('520.00') }));
  await h.send(vendorEmail({ from: COOLAIR, inReplyTo: opened.invites[COOLAIR]!.messageId, text: 'We can come on Tuesday; the price follows after we see it.' }));
  await h.drain();
  const [spark] = await db.query<{ id: string }>(`SELECT q.id FROM s4_quotes q JOIN s4_rfq_vendors v ON v.id = q.rfq_vendor_id WHERE v.vendor_email = $1 AND v.rfq_id = $2`, [SPARK, opened.rfqId]);
  const chosen = await selectQuote(db, {
    tenantId: TENANT,
    rfqId: opened.rfqId,
    quoteId: spark!.id,
    amountMinor: 52_000,
    taxBasis: 'included',
    reason: 'Spark can start tomorrow; Budi only next week',
    listVersion: await currentListVersion(db, TENANT, opened.rfqId),
    actor: SARI,
    config: await loadS4Config(db, TENANT),
    timeZone: 'UTC',
  });
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const poId = (chosen as { poId: string }).poId;
  assert.equal((await approvePo(db, { tenantId: TENANT, poId, actor: ANA })).ok, true);
  await h.drain();
  assert.equal((await answerPo(db, { tenantId: TENANT, poId, answer: 'accepted', note: 'Spark confirmed by email', actor: SARI })).ok, true);

  const window = { tenantId: TENANT, from: new Date(Date.now() - DAY), to: new Date(Date.now() + DAY) };
  const n = await s4WeeklyNumbers(db, window);
  assert.deepEqual(n.rfqs, { sent: 1, completed: 1, cancelled: 0 });
  assert.equal(n.invitationsSent, 3);
  assert.equal(n.vendorsAnswered, 3);
  assert.equal(n.answeredAfterReminder, 0);
  assert.equal(n.quotesRecorded, 2);
  assert.equal(n.quotesRecordedAutomatically, 2);
  assert.ok(n.firstQuoteMedianHours !== null && n.secondQuoteMedianHours !== null);
  assert.equal(n.notCheapestChoices, 1);
  assert.deepEqual(n.notCheapestReasons, ['Spark can start tomorrow; Budi only next week']);
  assert.deepEqual(n.posByOutcome, { accepted: 1, refused: 0, cancelled: 0, unansweredNow: 0 });
  assert.deepEqual(n.acceptedValue, { USD: 52_000 });
  const text = renderS4Weekly(n);
  assert.match(text, /^S4 procurement \(SIMULATION/);
  assert.match(text, /USD 520\.00/);
  assert.match(text, /3 of 3 \(100\.0%\)/);
  assert.doesNotMatch(text, /saving(?!s are reported)/i, 'no savings figure (PRD §8)');

  const empty = await s4WeeklyNumbers(db, { tenantId: TENANT, from: new Date(Date.now() - 10 * DAY), to: new Date(Date.now() - 9 * DAY) });
  assert.equal(empty.rfqs.sent, 0);
  assert.match(renderS4Weekly(empty), /n\/a/);

  const metrics = await s4Metrics(db, TENANT);
  assert.deepEqual(metrics.s4_rfqs_total, { completed: 1 });
  assert.deepEqual(metrics.s4_pos_total, { accepted: 1 });
  assert.equal(metrics.s4_vendor_response_ratio, 1);
  assert.equal(metrics.s4_quotes_auto_recorded_ratio, 1);
  assert.equal(metrics.s4_review_open, 1, "Coolair's reply without a price waits for a person");
});

test('retention: 179 days keeps, 181 days empties; never an open request or an unfinished message; a shared file stays', async () => {
  const attachmentDir = s4TestConfig(TENANT).mail.attachmentDir;
  const pdf = linesToPdf(['Budi Plumbing Services', 'Replace mixer tap cartridge', 'Total USD 450.00 including GST']);
  // Request one: Budi quotes with a PDF, then the request is cancelled. Request two stays open and holds the same PDF.
  const first = await openRfq(db, TENANT);
  const second = await openRfq(db, TENANT, { seed: false });
  const h = flow(db, TENANT, copyingModel());
  await h.send(vendorEmail({ from: BUDI, inReplyTo: first.invites[BUDI]!.messageId, text: quoteText('450.00'), attachments: [attachment(pdf, 'quote.pdf')] }));
  await h.send(vendorEmail({ from: BUDI, inReplyTo: second.invites[BUDI]!.messageId, text: quoteText('450.00'), attachments: [attachment(pdf, 'quote.pdf')] }));
  await h.send(vendorEmail({ from: COOLAIR, inReplyTo: first.invites[COOLAIR]!.messageId, text: 'The price follows after we see it.' }));
  await h.drain();
  assert.equal((await cancelRfq(db, { tenantId: TENANT, rfqId: first.rfqId, reason: 'owner fixed it', actor: SARI })).ok, true);

  const messages = await db.query<{ id: string; rfq_id: string; status: string; received_at: Date }>(
    `SELECT m.id, v.rfq_id, m.status, m.received_at FROM s4_messages m JOIN s4_rfq_vendors v ON v.id = m.rfq_vendor_id WHERE m.tenant_id = $1 ORDER BY m.received_at`,
    [TENANT],
  );
  const done = messages.find((m) => m.rfq_id === first.rfqId && m.status === 'recorded')!;
  const waiting = messages.find((m) => m.status === 'needs_review')!;
  const onOpen = messages.find((m) => m.rfq_id === second.rfqId)!;
  assert.ok(done && waiting && onOpen);
  const [file] = await db.query<{ storage_path: string }>('SELECT storage_path FROM s4_message_documents WHERE message_id = $1', [done.id]);
  assert.ok(file?.storage_path && existsSync(file.storage_path));

  const day179 = new Date(new Date(done.received_at).getTime() + 179 * DAY);
  assert.deepEqual(await applyS4Retention(db, { apply: true, attachmentDir, now: day179 }), { messagesCleared: 0, documentsCleared: 0, filesDeleted: 0, filesKeptShared: 0, extractionsCleared: 0 });

  const day181 = new Date(new Date(done.received_at).getTime() + 181 * DAY);
  const dry = await applyS4Retention(db, { apply: false, attachmentDir, now: day181 });
  assert.equal(dry.messagesCleared, 1, 'only the finished message of the cancelled request');
  assert.equal(dry.documentsCleared, 1);
  assert.ok(existsSync(file.storage_path), 'a dry run changes nothing');

  const applied = await applyS4Retention(db, { apply: true, attachmentDir, now: day181 });
  assert.equal(applied.filesKeptShared, 1, 'the open request still points to the same file');
  assert.equal(applied.filesDeleted, 0);
  assert.ok(existsSync(file.storage_path));
  const [cleared] = await db.query<{ subject: string | null; body_text: string | null }>('SELECT subject, body_text FROM s4_messages WHERE id = $1', [done.id]);
  assert.deepEqual(cleared, { subject: null, body_text: null });
  const [doc] = await db.query<{ storage_path: string | null; extracted_text: string | null }>('SELECT storage_path, extracted_text FROM s4_message_documents WHERE message_id = $1', [done.id]);
  assert.deepEqual(doc, { storage_path: null, extracted_text: null });
  const extractions = await db.query('SELECT 1 FROM s4_extractions WHERE message_id = $1 AND (raw_output IS NOT NULL OR validated_output IS NOT NULL)', [done.id]);
  assert.equal(extractions.length, 0);
  const [event] = await db.query<{ payload: Record<string, unknown> }>('SELECT e.payload FROM events e JOIN s4_messages m ON m.event_id = e.id WHERE m.id = $1', [done.id]);
  assert.equal(event!.payload.text, undefined);
  for (const kept of [waiting, onOpen]) {
    const [row] = await db.query<{ body_text: string | null }>('SELECT body_text FROM s4_messages WHERE id = $1', [kept.id]);
    assert.ok(row!.body_text, 'an unfinished message and a message of an open request keep their text');
  }
  const [quote] = await db.query<{ total_minor: string }>('SELECT total_minor FROM s4_quotes WHERE message_id = $1', [done.id]);
  assert.equal(quote!.total_minor, '45000', 'the quote itself stays');

  // Once the second request is closed too and its message is old enough, the last reference goes and so does the file.
  assert.equal((await cancelRfq(db, { tenantId: TENANT, rfqId: second.rfqId, reason: 'owner fixed it', actor: SARI })).ok, true);
  const later = await applyS4Retention(db, { apply: true, attachmentDir, now: new Date(day181.getTime() + DAY) });
  assert.equal(later.filesDeleted, 1);
  assert.ok(!existsSync(file.storage_path));
});

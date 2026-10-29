import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { htmlToText, normalizeMessageId, parseEml } from '../normalize.ts';

const FIXTURES = path.resolve(import.meta.dirname, '../../../../../fixtures/email');

async function load(name: string): Promise<Buffer> {
  return readFile(path.join(FIXTURES, name));
}

test('normalizeMessageId: strips brackets and lowercases', () => {
  assert.equal(normalizeMessageId('<CAF123.Plain@Mail.Example.com>'), 'caf123.plain@mail.example.com');
  assert.equal(normalizeMessageId(null), '');
});

test('parseEml: plain text message', async () => {
  const email = await parseEml(await load('01-plain.eml'));
  assert.equal(email.messageId, 'caf123.plain.0001@mail.example.com');
  assert.equal(email.from.address, 'sari@example.com');
  assert.equal(email.from.name, 'Sari Wulandari');
  assert.deepEqual(email.to.map((t) => t.address), ['maintenance@example.com']);
  assert.equal(email.subject, 'Leaking tap in unit 4B');
  assert.match(email.text ?? '', /kitchen tap in unit 4B/);
  assert.deepEqual(email.attachments, []);
});

test('parseEml: html-only message still yields text', async () => {
  const email = await parseEml(await load('02-html-only.eml'));
  assert.match(email.text ?? '', /air conditioner/i);
  assert.match(email.text ?? '', /unit 12A/);
  assert.equal(email.html === null, false);
});

test('parseEml: decodes quoted-printable and iso-8859-1', async () => {
  const email = await parseEml(await load('03-quoted-printable.eml'));
  assert.match(email.text ?? '', /évier/);
  assert.match(email.text ?? '', /bouché/);
});

test('parseEml: reply keeps the reporter words and drops the quote', async () => {
  const email = await parseEml(await load('04-reply-quoted.eml'));
  assert.match(email.text ?? '', /unit is 4B/);
  assert.doesNotMatch(email.text ?? '', /We received your maintenance request/);
  assert.equal(email.inReplyTo, 's1ntf_01k8ack000000000000000001@example.com');
  assert.deepEqual(email.references, [
    'caf123.plain.0001@mail.example.com',
    's1ntf_01k8ack000000000000000001@example.com',
  ]);
});

test('parseEml: attachment checksum is stable and content is preserved', async () => {
  const email = await parseEml(await load('06-attachment.eml'));
  assert.equal(email.attachments.length, 1);
  const attachment = email.attachments[0]!;
  assert.equal(attachment.filename, 'heater.png');
  assert.equal(attachment.mimeType, 'image/png');
  assert.match(attachment.checksumSha256, /^[0-9a-f]{64}$/);
  assert.ok(attachment.bytes > 0);
  assert.equal(attachment.content.length, attachment.bytes);
});

test('htmlToText: strips tags, entities and script content', () => {
  const text = htmlToText('<div>Hello&nbsp;<b>world</b><script>alert(1)</script></div>');
  assert.equal(text, 'Hello world');
});

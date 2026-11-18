import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { classifyInbound } from '../filter.ts';
import { parseEml } from '../normalize.ts';

const FIXTURES = path.resolve(import.meta.dirname, '../../../../../fixtures/email');
const SELF = { addresses: ['maintenance@example.com'] };

async function load(name: string) {
  return parseEml(await readFile(path.join(FIXTURES, name)));
}

test('filter: accepts a normal request', async () => {
  assert.deepEqual(classifyInbound(await load('01-plain.eml'), SELF), { accept: true });
});

test('filter: drops mail from our own address', async () => {
  const email = await load('01-plain.eml');
  email.from = { address: 'maintenance@example.com', name: null };
  const decision = classifyInbound(email, SELF);
  assert.equal(decision.accept, false);
  assert.equal(decision.accept ? null : decision.reason, 'self');
});

test('filter: drops auto-replies', async () => {
  const decision = classifyInbound(await load('05-auto-reply.eml'), SELF);
  assert.equal(decision.accept, false);
  assert.equal(decision.accept ? null : decision.reason, 'auto_submitted');
});

test('filter: drops bulk and list mail', async () => {
  const email = await load('01-plain.eml');
  email.precedence = 'bulk';
  assert.equal(classifyInbound(email, SELF).accept, false);
  email.precedence = null;
  email.listId = '<news.example.com>';
  assert.equal(classifyInbound(email, SELF).accept, false);
});

test('filter: drops bounces', async () => {
  const email = await load('01-plain.eml');
  email.from = { address: 'MAILER-DAEMON@example.com', name: null };
  const decision = classifyInbound(email, SELF);
  assert.equal(decision.accept, false);
  assert.equal(decision.accept ? null : decision.reason, 'bounce');
});

test('filter: drops messages without a Message-ID', async () => {
  const email = await load('01-plain.eml');
  email.messageId = '';
  const decision = classifyInbound(email, SELF);
  assert.equal(decision.accept ? null : decision.reason, 'no_message_id');
});

test('filter: an attachment, however large, never drops the email itself', async () => {
  const email = await load('06-attachment.eml');
  email.attachments = email.attachments.map((attachment) => ({ ...attachment, bytes: 50 * 1024 * 1024 }));
  assert.deepEqual(classifyInbound(email, { addresses: [] }), { accept: true });
});

test('filter: an empty sender allowlist accepts every sender', async () => {
  const email = await load('01-plain.eml');
  email.from = { address: 'anyone@example.org', name: null };
  assert.deepEqual(classifyInbound(email, { ...SELF, allowedSenders: [] }), { accept: true });
});

test('filter: a sender allowlist drops everyone else, case-insensitively', async () => {
  const options = { ...SELF, allowedSenders: [' Tenant@Example.org '] };
  const email = await load('01-plain.eml');
  email.from = { address: 'tenant@example.org', name: null };
  assert.deepEqual(classifyInbound(email, options), { accept: true });

  email.from = { address: 'no-reply@accounts.example.net', name: null };
  const decision = classifyInbound(email, options);
  assert.equal(decision.accept, false);
  assert.equal(decision.accept ? null : decision.reason, 'sender_not_allowed');
});

test('filter: our own address is still "self" even when it is on the allowlist', async () => {
  const email = await load('01-plain.eml');
  email.from = { address: 'maintenance@example.com', name: null };
  const decision = classifyInbound(email, { ...SELF, allowedSenders: ['maintenance@example.com'] });
  assert.equal(decision.accept ? null : decision.reason, 'self');
});

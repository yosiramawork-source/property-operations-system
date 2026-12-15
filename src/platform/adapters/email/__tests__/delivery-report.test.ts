import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { classifyInbound } from '../filter.ts';
import { parseEml } from '../normalize.ts';
import { bounceEml } from './dsn.ts';

const OURS = 's1ntf_01ABCDEF@example.com';

test('delivery report: the same facts are read from Gmail, Postfix and Exchange bounces', async () => {
  for (const style of ['gmail', 'postfix', 'exchange'] as const) {
    const email = await parseEml(bounceEml({ style, messageId: OURS, recipient: 'Sari@Example.org', earlier: ['caf.sari@mail.example.org'] }));
    assert.match(email.contentType ?? '', /multipart\/report.*report-type=delivery-status/, `${style}: the header is readable, not "[object Object]"`);
    assert.equal(email.deliveryReport?.originalMessageId, OURS.toLowerCase(), style);
    assert.equal(email.deliveryReport?.recipients.length, 1, style);
    const [recipient] = email.deliveryReport!.recipients;
    assert.deepEqual(recipient!.addresses, ['sari@example.org'], style);
    assert.equal(recipient!.action, 'failed', style);
    assert.equal(recipient!.status, '5.1.1', style);
    assert.match(recipient!.diagnostic ?? '', /550-5\.1\.1 .* does not exist/, `${style}: a folded line is read whole`);
  }
});

test('delivery report: "still trying" is read as delayed, and a normal email has no report', async () => {
  const delayed = await parseEml(bounceEml({ messageId: OURS, recipient: 'sari@example.org', action: 'delayed' }));
  assert.equal(delayed.deliveryReport?.recipients[0]?.action, 'delayed');
  const plain = await parseEml(await readFile(path.resolve(import.meta.dirname, '../../../../../fixtures/email/01-plain.eml')));
  assert.equal(plain.deliveryReport, null);
  assert.match(plain.contentType ?? '', /^text\/plain/);
});

test('filter: a bounce is named "bounce" with the allowlist on, and although it says it is an auto-reply', async () => {
  const email = await parseEml(bounceEml({ messageId: OURS, recipient: 'sari@example.org' }));
  for (const allowedSenders of [[], ['tenant@example.org']]) {
    const decision = classifyInbound(email, { addresses: ['maintenance@example.com'], allowedSenders });
    assert.equal(decision.accept, false);
    assert.equal(decision.accept ? null : decision.reason, 'bounce');
  }
  // A delivery report from a server that uses an ordinary sender address.
  const unusual = classifyInbound({ ...email, from: { address: 'noreply@mx.example.net', name: null }, messageId: '' }, { addresses: ['maintenance@example.com'] });
  assert.equal(unusual.accept ? null : unusual.reason, 'bounce');
});

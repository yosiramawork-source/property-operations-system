import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseAddress, isNoReply, isOwnAddress } from '../addresses.ts';

test('addresses: plus variants of our addresses are ours; no-reply never takes an answer', () => {
  assert.equal(baseAddress(' Box+Procurement@Example.com '), 'box@example.com');
  const own = ['box@example.com', 'box+invoices@example.com'];
  assert.equal(isOwnAddress('box+procurement@example.com', own), true, 'one mailbox receives every plus address');
  assert.equal(isOwnAddress('BOX@example.com', own), true);
  assert.equal(isOwnAddress('vendor@example.com', own), false);
  assert.equal(isOwnAddress('box@example.org', own), false, 'same local part, other domain');
  assert.equal(isNoReply('No-Reply@vendor.example'), true);
  assert.equal(isNoReply('noreply+x@vendor.example'), true);
  assert.equal(isNoReply('quotes@vendor.example'), false);
});

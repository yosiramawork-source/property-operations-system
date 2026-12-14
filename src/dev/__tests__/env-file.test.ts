import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseAddress, mergeList, plusAddress, readEnvValue, setEnvValue } from '../env-file.ts';

test('a value is replaced in place; comments, order, CRLF and quotes stay', () => {
  const before = '# mailbox\r\nIMAP_USER=ops@gmail.com\r\nINBOUND_SENDER_ALLOWLIST="a@x.com,b@x.com"\r\n# INBOUND_SENDER_ALLOWLIST=old@x.com\r\nLLM_MODE=openai\r\n';
  const after = setEnvValue(before, 'INBOUND_SENDER_ALLOWLIST', 'a@x.com,b@x.com,c@x.com');
  assert.equal(after, '# mailbox\r\nIMAP_USER=ops@gmail.com\r\nINBOUND_SENDER_ALLOWLIST="a@x.com,b@x.com,c@x.com"\r\n# INBOUND_SENDER_ALLOWLIST=old@x.com\r\nLLM_MODE=openai\r\n');
  assert.equal(readEnvValue(after, 'INBOUND_SENDER_ALLOWLIST'), 'a@x.com,b@x.com,c@x.com');
});

test('a missing key is added as one line at the end, also when the file has no final newline', () => {
  assert.equal(setEnvValue('A=1\n', 'SIM_ADMIN_TOKEN', 'opt_x'), 'A=1\nSIM_ADMIN_TOKEN=opt_x\n');
  assert.equal(setEnvValue('A=1', 'SIM_ADMIN_TOKEN', 'opt_x'), 'A=1\nSIM_ADMIN_TOKEN=opt_x\n');
  assert.equal(setEnvValue('', 'B', '2'), 'B=2\n');
});

test('reading: commented lines never count, the last line wins, empty is empty, inline comments are dropped', () => {
  const text = '#SIM_ADMIN_TOKEN=commented\nSIM_ADMIN_TOKEN=\nX=first\nX=second # note\n';
  assert.equal(readEnvValue(text, 'SIM_ADMIN_TOKEN'), '');
  assert.equal(readEnvValue(text, 'X'), 'second');
  assert.equal(readEnvValue(text, 'MISSING'), undefined);
});

test('a list keeps every entry and adds only what is missing, without case', () => {
  assert.deepEqual(mergeList('a@x.com, B@x.com', ['b@x.com', 'c@x.com']), { value: 'a@x.com,B@x.com,c@x.com', added: ['c@x.com'] });
  assert.deepEqual(mergeList(undefined, ['c@x.com']), { value: 'c@x.com', added: ['c@x.com'] });
});

test('plus addresses', () => {
  assert.equal(plusAddress('Sim.Account@gmail.com', 'vendora'), 'sim.account+vendora@gmail.com');
  assert.equal(plusAddress('ops+maintenance@gmail.com', 'procurement'), 'ops+procurement@gmail.com');
  assert.equal(baseAddress('ops+leasing@gmail.com'), 'ops@gmail.com');
  assert.throws(() => plusAddress('not-an-address', 'x'));
});

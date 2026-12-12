import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plusOf, probeMessages, probeVerdict, redactor, summarizeAuth, type ReceivedProbe } from '../leasing-probe.ts';

const account = 'Sim.Tester@gmail.com';
const mailbox = 'ops.box@gmail.com';
const sent = probeMessages({ account, target: plusOf(mailbox, 'leasing'), stamp: 7 });

function got(kind: ReceivedProbe['kind'], from: string | null, replyTo: string[] = [], folder: ReceivedProbe['folder'] = 'inbox'): ReceivedProbe {
  return { kind, folder, from, replyTo, originalFrom: null, auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } };
}

test('leasing probe: three messages from one account, plus senders and a portal Reply-To, to the +leasing address', () => {
  assert.deepEqual(
    sent.map((m) => [m.kind, m.from, m.replyTo, m.to]),
    [
      ['direct_plus', 'sim.tester+p001@gmail.com', null, 'ops.box+leasing@gmail.com'],
      ['portal_plus', 'sim.tester+portal@gmail.com', 'sim.tester+p002@gmail.com', 'ops.box+leasing@gmail.com'],
      ['plain', 'sim.tester@gmail.com', null, 'ops.box+leasing@gmail.com'],
    ],
  );
  assert.equal(new Set(sent.map((m) => m.messageId)).size, 3);
  assert.equal(plusOf('ops.box+invoices@gmail.com', 'leasing'), 'ops.box+leasing@gmail.com');
});

test('leasing probe: outcome A when both plus senders and the Reply-To are kept', () => {
  const verdict = probeVerdict(sent, [
    got('direct_plus', 'sim.tester+p001@gmail.com'),
    got('portal_plus', 'sim.tester+portal@gmail.com', ['sim.tester+p002@gmail.com'], 'spam'),
    got('plain', 'sim.tester@gmail.com'),
  ]);
  assert.equal(verdict.outcome, 'A');
  assert.deepEqual(verdict.inSpam, ['portal_plus']);
});

test('leasing probe: outcome B when Gmail replaces a plus sender with the account', () => {
  const verdict = probeVerdict(sent, [
    got('direct_plus', 'sim.tester@gmail.com'),
    got('portal_plus', 'sim.tester@gmail.com', ['sim.tester+p002@gmail.com']),
    got('plain', 'sim.tester@gmail.com'),
  ]);
  assert.equal(verdict.outcome, 'B');
});

test('leasing probe: unclear when a probe is missing or the portal Reply-To is lost', () => {
  const missing = probeVerdict(sent, [got('direct_plus', 'sim.tester+p001@gmail.com'), null, got('plain', 'sim.tester@gmail.com')]);
  assert.equal(missing.outcome, 'unclear');
  assert.deepEqual(missing.missing, ['portal_plus']);
  const lostReplyTo = probeVerdict(sent, [
    got('direct_plus', 'sim.tester+p001@gmail.com'),
    got('portal_plus', 'sim.tester+portal@gmail.com', []),
    got('plain', 'sim.tester@gmail.com'),
  ]);
  assert.equal(lostReplyTo.outcome, 'unclear');
});

test('leasing probe: the owner addresses and their plus variants never appear in output', () => {
  const redact = redactor({ account, mailbox });
  const header =
    'mx.google.com; spf=pass (google.com: domain of sim.tester+p001@gmail.com designates 1.2.3.4) smtp.mailfrom=Sim.Tester+P001@gmail.com; to ops.box+leasing@gmail.com and sim.testerX@gmail.com';
  const out = redact(header);
  assert.doesNotMatch(out, /sim\.tester\+|ops\.box/i);
  assert.match(out, /<akun>\+p001@gmail\.com/);
  assert.match(out, /<mailbox>\+leasing@gmail\.com/);
  assert.match(out, /sim\.testerX@gmail\.com/, 'a different address is left alone');
  assert.equal(redactor({ account: 'me@private.example', mailbox })('me+portal@private.example'), '<akun>+portal@<domain>');
  assert.deepEqual(summarizeAuth(header), { spf: 'pass', dkim: null, dmarc: null });
});

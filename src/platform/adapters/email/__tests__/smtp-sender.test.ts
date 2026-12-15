import assert from 'node:assert/strict';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, test } from 'node:test';
import { simpleParser } from 'mailparser';
import type { SmtpConfig } from '../../../config.ts';
import { AuthError, PermanentError, TransientError } from '../../../../shared/errors.ts';
import { parseEml } from '../normalize.ts';
import { createSmtpSender, type OutboundMail } from '../smtp-sender.ts';

// The real nodemailer against a small SMTP server in this process. Written for
// the upgrade from nodemailer 7 to 10 (15 December 2026): the headers our
// threads depend on, and the error codes our retry policy reads, must survive
// a library upgrade.

type Behaviour = { auth?: 'refuse'; recipient?: 550 | 450; drop?: 'after-data' };

let server: Server | null = null;
const sockets = new Set<Socket>();

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = null;
});

async function smtpServer(behaviour: Behaviour = {}): Promise<{ config: SmtpConfig; envelopes: { from: string; to: string[] }[]; messages: string[] }> {
  const envelopes: { from: string; to: string[] }[] = [];
  const messages: string[] = [];
  server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    let buffer = '';
    let inData = false;
    let envelope = { from: '', to: [] as string[] };
    const say = (line: string): void => void socket.write(`${line}\r\n`);
    say('220 test ESMTP');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          const message = buffer.slice(0, end + 2);
          buffer = buffer.slice(end + 5);
          inData = false;
          if (behaviour.drop === 'after-data') {
            socket.destroy();
            return;
          }
          messages.push(message);
          envelopes.push(envelope);
          envelope = { from: '', to: [] };
          say('250 2.0.0 accepted');
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end === -1) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (/^EHLO/i.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^AUTH/i.test(line)) say(behaviour.auth === 'refuse' ? '535 5.7.8 Username and Password not accepted' : '235 2.7.0 ok');
        else if (/^MAIL FROM:/i.test(line)) {
          envelope.from = /<(.*?)>/.exec(line)![1]!;
          say('250 ok');
        } else if (/^RCPT TO:/i.test(line)) {
          if (behaviour.recipient) say(`${behaviour.recipient} no`);
          else {
            envelope.to.push(/<(.*?)>/.exec(line)![1]!);
            say('250 ok');
          }
        } else if (/^DATA/i.test(line)) {
          inData = true;
          say('354 go on');
        } else if (/^QUIT/i.test(line)) {
          say('221 bye');
          socket.end();
        } else say('250 ok');
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { config: { host: '127.0.0.1', port, secure: false, user: 'ops@example.com', password: 'not-a-real-password', from: 'Operations <ops@example.com>' }, envelopes, messages };
}

const MAIL: OutboundMail = {
  to: 'vendor@example.net',
  subject: 'Permintaan harga – kran dapur',
  text: 'Halo,\n\nMohon kirim harga.\n.\nBaris setelah titik.',
  messageId: '<s4ntf_01abc@example.com>',
  inReplyTo: '<s4ntf_00first@example.com>',
  references: ['<s4ntf_00first@example.com>', '<reply.1@example.net>'],
  replyTo: 'ops+procurement@example.com',
};

test('smtp: the message arrives with the headers our threads and filters depend on', async () => {
  const smtp = await smtpServer();
  const sender = createSmtpSender(smtp.config);
  const result = await sender.send(MAIL);
  sender.close();

  assert.equal(result.providerMessageId, MAIL.messageId);
  assert.deepEqual(smtp.envelopes, [{ from: 'ops@example.com', to: ['vendor@example.net'] }]);
  // Undo SMTP's dot stuffing, as a server does.
  const raw = Buffer.from(smtp.messages[0]!.replace(/\r\n\.\./g, '\r\n.'));
  const received = await parseEml(raw);
  assert.equal(received.messageId, 's4ntf_01abc@example.com');
  assert.equal(received.inReplyTo, 's4ntf_00first@example.com');
  assert.deepEqual(received.references, ['s4ntf_00first@example.com', 'reply.1@example.net']);
  assert.deepEqual(received.from, { address: 'ops@example.com', name: 'Operations' });
  assert.deepEqual(received.replyTo, ['ops+procurement@example.com']);
  assert.equal(received.subject, MAIL.subject);
  assert.equal(received.autoSubmitted, 'auto-generated');
  assert.equal((await simpleParser(raw)).text?.trim(), MAIL.text);
});

test('smtp: a system may send from its own address; the envelope follows it', async () => {
  const smtp = await smtpServer();
  const sender = createSmtpSender(smtp.config);
  await sender.send({ ...MAIL, from: 'ops+procurement@example.com' });
  sender.close();
  assert.equal(smtp.envelopes[0]!.from, 'ops+procurement@example.com');
  assert.match(smtp.messages[0]!, /^From: ops\+procurement@example\.com$/m);
});

test('smtp: 535 is a credential problem, 550 a recipient problem, everything else is retried', async () => {
  const cases = [
    [{ auth: 'refuse' }, AuthError],
    [{ recipient: 550 }, PermanentError],
    [{ recipient: 450 }, TransientError],
    [{ drop: 'after-data' }, TransientError],
  ] as const;
  for (const [behaviour, expected] of cases) {
    const smtp = await smtpServer(behaviour);
    const sender = createSmtpSender(smtp.config);
    await assert.rejects(sender.send(MAIL), (error: unknown) => error instanceof expected, JSON.stringify(behaviour));
    sender.close();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server!.close(resolve));
    server = null;
  }
});

test('smtp: a server that is not there is retried', async () => {
  const smtp = await smtpServer();
  await new Promise((resolve) => server!.close(resolve));
  server = null;
  const sender = createSmtpSender(smtp.config);
  await assert.rejects(sender.send(MAIL), (error: unknown) => error instanceof TransientError);
  sender.close();
});

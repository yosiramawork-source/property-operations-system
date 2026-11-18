import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { ImapMailSource, type ImapClient } from '../imap-source.ts';

const FIXTURES = path.resolve(import.meta.dirname, '../../../../../fixtures/email');
const CONFIG = { host: 'imap.example.com', port: 993, secure: true, user: 'maintenance@example.com', password: 'x' };

/** An in-memory mailbox that behaves like the parts of IMAP the source uses. */
async function fakeMailbox(count: number) {
  const source = await readFile(path.join(FIXTURES, '01-plain.eml'));
  const messages = new Map<number, { seen: boolean }>();
  for (let uid = 1; uid <= count; uid += 1) messages.set(uid, { seen: false });
  const calls = { flagged: [] as number[][], fetched: [] as number[] };
  const client = (): ImapClient =>
    ({
      mailbox: { uidValidity: 7n },
      async connect() {},
      async logout() {},
      close() {},
      on() {
        return this;
      },
      async getMailboxLock() {
        return { path: 'INBOX', release() {} };
      },
      async search() {
        return [...messages].filter(([, m]) => !m.seen).map(([uid]) => uid);
      },
      async fetchOne(uid: string) {
        calls.fetched.push(Number(uid));
        return { source };
      },
      async messageFlagsAdd(uids: number[], flags: string[]) {
        assert.deepEqual(flags, ['\\Seen'], 'the IMAP system flag, with its backslash');
        calls.flagged.push([...uids]);
        for (const uid of uids) messages.get(uid)!.seen = true;
        return true;
      },
    }) as unknown as ImapClient;
  return { client, messages, calls };
}

test('imap: an acknowledged message is marked read at the next poll, never before', async () => {
  const box = await fakeMailbox(3);
  const imap = new ImapMailSource(CONFIG, 'INBOX', box.client);

  const first = await imap.poll();
  assert.equal(first.length, 3);
  assert.deepEqual(box.calls.flagged, [], 'nothing is marked read while it is being ingested');

  imap.acknowledge(first[0]!);
  imap.acknowledge(first[2]!); // the second one failed to ingest: not acknowledged

  const second = await imap.poll();
  assert.deepEqual(box.calls.flagged, [[1, 3]]);
  assert.equal(second.length, 1, 'the one that failed is offered again');
  assert.equal(box.messages.get(2)!.seen, false, 'and stays unread in the mailbox');
});

test('imap: after a restart only unread mail is downloaded again', async () => {
  const box = await fakeMailbox(3);
  const before = new ImapMailSource(CONFIG, 'INBOX', box.client);
  for (const email of await before.poll()) before.acknowledge(email);
  await before.poll(); // marks all three read

  const after = new ImapMailSource(CONFIG, 'INBOX', box.client); // a new process
  box.calls.fetched.length = 0;
  assert.equal((await after.poll()).length, 0);
  assert.deepEqual(box.calls.fetched, [], 'no old message is downloaded again');
});

test('imap: a failed login closes the connection and fails the poll, nothing else', async () => {
  let closed = false;
  let errorListener = false;
  const failing = (): ImapClient =>
    ({
      mailbox: false,
      on(event: string) {
        if (event === 'error') errorListener = true;
        return this;
      },
      close() {
        closed = true;
      },
      async connect() {
        throw Object.assign(new Error('Command failed'), { responseText: 'Invalid credentials (Failure)' });
      },
    }) as unknown as ImapClient;
  const imap = new ImapMailSource(CONFIG, 'INBOX', failing);
  await assert.rejects(imap.poll(), /Command failed/);
  assert.equal(closed, true, 'no half-open socket is left to time out later');
  assert.equal(errorListener, true, 'a late socket error is logged, not thrown');
});

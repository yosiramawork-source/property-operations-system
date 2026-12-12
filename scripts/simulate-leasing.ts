/**
 * Simulated prospective tenants for the S3 laptop phase (ADR-0009, S3 plan).
 *
 *   npm run simulate:leasing -- probe [--wait 240]
 *
 * probe  plan task 0 (src/dev/leasing-probe.ts): sends three emails from the
 *        simulator test account (SIM_TENANT_EMAIL) to S3's address,
 *        <mailbox>+leasing@…, 10 seconds apart; then reads them back from the
 *        system mailbox (IMAP_USER) over IMAP: the From and Reply-To that
 *        arrived, SPF/DKIM/DMARC, and whether Gmail put them in Spam. It
 *        prints outcome A or B. The probes are then marked read, so the poller
 *        never turns them into work once S3 has a handler.
 *
 * send and report come with plan task 10.
 *
 * Output and logs/leasing-probe.jsonl show <akun> and <mailbox> instead of
 * the owner's addresses, so they can be pasted into the plan and the chat.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import nodemailer from 'nodemailer';
import { classifyInbound } from '../src/platform/adapters/email/filter.ts';
import { parseEml } from '../src/platform/adapters/email/normalize.ts';
import {
  plusOf,
  probeMessages,
  probeVerdict,
  redactor,
  summarizeAuth,
  type ProbeMessage,
  type ReceivedProbe,
} from '../src/dev/leasing-probe.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file here: rely on the environment (or node --env-file).
}

const root = path.resolve(import.meta.dirname, '..');
const LOG = path.join(root, 'logs', 'leasing-probe.jsonl');
const mode = process.argv[2];
function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function need(names: string[]): Record<string, string> {
  const missing = names.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) throw new Error(`set ${missing.join(', ')} in .env (values are never printed)`);
  return Object.fromEntries(names.map((name) => [name, process.env[name]!.trim()]));
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function addresses(value: AddressObject | AddressObject[] | undefined): string[] {
  const objects = value ? (Array.isArray(value) ? value : [value]) : [];
  return objects.flatMap((o) => o.value.map((entry) => (entry.address ?? '').toLowerCase())).filter(Boolean);
}

/** The header lines worth recording, as received (unfolded). */
const SHOWN = ['from', 'reply-to', 'sender', 'x-google-original-from', 'return-path', 'authentication-results', 'received-spf'];
function headerLines(mail: ParsedMail): string[] {
  return mail.headerLines.filter((h) => SHOWN.includes(h.key)).map((h) => h.line.replace(/\r?\n[ \t]+/g, ' '));
}

async function probe(): Promise<void> {
  const env = need(['SIM_TENANT_EMAIL', 'SIM_TENANT_PASSWORD', 'IMAP_HOST', 'IMAP_USER', 'IMAP_PASSWORD']);
  const account = env.SIM_TENANT_EMAIL!;
  const mailbox = env.IMAP_USER!;
  const redact = redactor({ account, mailbox });
  const target = plusOf(mailbox, 'leasing');
  const waitSeconds = Number(arg('wait', '240'));
  const stamp = Date.now();
  const messages = probeMessages({ account, target, stamp });

  const transport = nodemailer.createTransport({
    host: process.env.SIM_SMTP_HOST ?? 'smtp.gmail.com',
    port: Number(process.env.SIM_SMTP_PORT ?? 587),
    secure: false,
    auth: { user: account, pass: env.SIM_TENANT_PASSWORD! },
  });
  console.log(`probe ${stamp}: sending 3 emails to ${redact(target)}, 10 s apart`);
  for (const [index, message] of messages.entries()) {
    const info = await transport.sendMail({
      from: { name: message.fromName, address: message.from },
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      to: message.to,
      subject: message.subject,
      text: message.text,
      messageId: message.messageId,
    });
    console.log(`  ${index + 1}/3 ${message.kind.padEnd(11)} From ${redact(message.from)}${message.replyTo ? `, Reply-To ${redact(message.replyTo)}` : ''}: accepted by SMTP ${info.accepted.length}/1`);
    if (index < messages.length - 1) await sleep(10_000);
  }
  transport.close();

  const received = await readBack(messages, env, waitSeconds);
  const verdict = probeVerdict(messages, received.map((r) => r?.summary ?? null));

  // What the platform's L1 filter does with each probe today, with the
  // current INBOUND_SENDER_ALLOWLIST: the reason ADR-0014 item 5 exists.
  const filterToday = await Promise.all(
    received.map(async (r) => {
      if (!r) return null;
      const decision = classifyInbound(await parseEml(r.source), {
        addresses: list(process.env.SELF_ADDRESSES),
        allowedSenders: list(process.env.INBOUND_SENDER_ALLOWLIST),
      });
      return decision.accept ? 'accept' : `skipped:${decision.reason}`;
    }),
  );

  const result = {
    probe: stamp,
    at: new Date().toISOString(),
    target: redact(target),
    allowlist_in_use: list(process.env.INBOUND_SENDER_ALLOWLIST).length > 0,
    messages: messages.map((m, i) => ({
      kind: m.kind,
      message_id: m.messageId,
      sent: { from: redact(m.from), reply_to: m.replyTo ? redact(m.replyTo) : null },
      received: received[i]
        ? {
            folder: received[i]!.summary.folder,
            from: received[i]!.summary.from ? redact(received[i]!.summary.from!) : null,
            reply_to: received[i]!.summary.replyTo.map(redact),
            x_google_original_from: received[i]!.summary.originalFrom ? redact(received[i]!.summary.originalFrom!) : null,
            auth: received[i]!.summary.auth,
            gmail_labels: received[i]!.labels,
            filter_today: filterToday[i],
            headers: received[i]!.headers.map(redact),
          }
        : null,
    })),
    verdict: { ...verdict, reasons: verdict.reasons.map(redact) },
  };
  mkdirSync(path.dirname(LOG), { recursive: true });
  appendFileSync(LOG, `${JSON.stringify(result)}\n`);
  console.log(JSON.stringify(result, null, 2));
  console.log(`\noutcome ${verdict.outcome}${verdict.inSpam.length > 0 ? `; in Spam: ${verdict.inSpam.join(', ')}` : '; nothing in Spam'}`);
  console.log(`recorded in ${path.relative(root, LOG)}`);
}

type Found = { summary: ReceivedProbe; labels: string[]; headers: string[]; source: Buffer };

/**
 * Looks for each probe by Message-ID in the inbox, then Spam, then All Mail,
 * every 15 seconds until all are found or the wait is over. Found probes are
 * marked read where they are.
 */
async function readBack(messages: ProbeMessage[], env: Record<string, string>, waitSeconds: number): Promise<(Found | null)[]> {
  const client = new ImapFlow({
    host: env.IMAP_HOST!,
    port: Number(process.env.IMAP_PORT ?? 993),
    secure: (process.env.IMAP_SECURE ?? 'true').toLowerCase() !== 'false',
    auth: { user: env.IMAP_USER!, pass: env.IMAP_PASSWORD! },
    logger: false,
  });
  client.on('error', (error: Error) => console.error(`imap: ${error.message}`));
  await client.connect();
  const found: (Found | null)[] = messages.map(() => null);
  try {
    const folders = await client.list();
    const spam = folders.find((f) => f.specialUse === '\\Junk')?.path;
    const all = folders.find((f) => f.specialUse === '\\All')?.path;
    const places: { path: string; folder: ReceivedProbe['folder'] }[] = [
      { path: 'INBOX', folder: 'inbox' },
      ...(spam ? [{ path: spam, folder: 'spam' as const }] : []),
      ...(all ? [{ path: all, folder: 'all_mail_only' as const }] : []),
    ];
    if (!spam) console.log('  note: no Spam folder (\\Junk) found over IMAP');
    const gmail = client.capabilities.has('X-GM-EXT-1');
    const deadline = Date.now() + waitSeconds * 1_000;
    while (found.some((f) => f === null)) {
      for (const place of places) {
        const lock = await client.getMailboxLock(place.path);
        try {
          for (const [i, message] of messages.entries()) {
            if (found[i]) continue;
            const id = message.messageId.replace(/[<>]/g, '');
            const uids = (await client.search(gmail ? { gmraw: `rfc822msgid:${id}` } : { header: { 'message-id': id } }, { uid: true })) || [];
            const uid = uids[0];
            if (uid === undefined) continue;
            const fetched = await client.fetchOne(String(uid), { source: true, labels: true }, { uid: true });
            if (!fetched || !fetched.source) continue;
            const mail = await simpleParser(fetched.source);
            const line = (key: string): string | null => mail.headerLines.find((h) => h.key === key)?.line ?? null;
            const original = line('x-google-original-from');
            const labels = [...(fetched.labels ?? [])];
            found[i] = {
              summary: {
                kind: message.kind,
                // All Mail also holds inbox messages; its labels tell which it was.
                folder: place.folder === 'all_mail_only' && labels.includes('\\Inbox') ? 'inbox' : place.folder,
                from: addresses(mail.from)[0] ?? null,
                replyTo: addresses(mail.replyTo),
                originalFrom: original ? (original.match(/<([^>]+)>/)?.[1] ?? original.replace(/^[^:]+:\s*/, '')).trim().toLowerCase() : null,
                auth: summarizeAuth(line('authentication-results')),
              },
              labels,
              headers: headerLines(mail),
              source: fetched.source,
            };
            await client.messageFlagsAdd([uid], ['\\Seen'], { uid: true });
            console.log(`  found ${message.kind} in ${place.folder}`);
          }
        } finally {
          lock.release();
        }
      }
      if (found.every(Boolean) || Date.now() > deadline) break;
      await sleep(15_000);
    }
  } finally {
    await client.logout();
  }
  return found;
}

try {
  if (mode === 'probe') await probe();
  else {
    console.error('usage: npm run simulate:leasing -- probe [--wait 240]   (send and report come with S3 plan task 10)');
    process.exitCode = 2;
  }
} catch (error) {
  // An SMTP or IMAP error can quote an address; never the password.
  const account = process.env.SIM_TENANT_EMAIL?.trim();
  const mailbox = process.env.IMAP_USER?.trim();
  const message = (error as Error).message;
  console.error(`simulate:leasing failed: ${account && mailbox ? redactor({ account, mailbox })(message) : message}`);
  process.exitCode = 1;
}

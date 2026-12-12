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
 *   npm run simulate:leasing -- send   [--count 10] [--seed 123] [--delay 12]
 *   npm run simulate:leasing -- report [--inbox]
 *   npm run simulate:leasing -- chaos burst | both-addresses
 *
 * send   plan task 10: a wave of prospects (src/dev/leasing-scenarios.ts) to
 *        S3's address, each recorded with what S3 should do in
 *        logs/leasing-simulation.jsonl. Task 0 outcome B: direct emails come
 *        from SIM_TENANT_EMAIL (one identity); portal emails from
 *        SIM_PORTAL_EMAIL with the prospect as <account>+pNNN in Reply-To.
 *        Without SIM_PORTAL_EMAIL only direct kinds are sent.
 * report compares what was expected with what S3 did, per kind; checks that
 *        equal-treatment pairs were treated the same; reply times from the
 *        database, and with --inbox from the simulator's own inbox (AC-8).
 * chaos  burst: one person, 10 emails in 5 minutes (S3-C7); both-addresses:
 *        one email to S1 and S3 at once (S3-C9).
 *
 * Gmail limits (ADR-0009 item 4) are shared with S1 and S2: at most about 30
 * emails per wave, 10 seconds apart, about 100 a day in total.
 *
 * Output and logs show <akun> and <mailbox> instead of the owner's addresses,
 * and the simulation log holds prospect tags (p007), never an address.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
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
import { generateLeasingScenarios, type LeasingScenario, type ScenarioExpectation } from '../src/dev/leasing-scenarios.ts';
import { loadConfig } from '../src/platform/config.ts';
import { createDb, type Db } from '../src/platform/state/db.ts';
import { loadS3Config } from '../src/systems/s3-leasing/domain/config.ts';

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

const SIM_LOG = path.join(root, 'logs', 'leasing-simulation.jsonl');

type SentEntry = {
  type: 'sent';
  sent_at: string;
  seed: number;
  index: number;
  message_id: string;
  kind: string;
  channel: 'direct' | 'portal';
  prospect: string | null;
  pair: string | null;
  expect: ScenarioExpectation;
};

function readSimLog(): SentEntry[] {
  if (!existsSync(SIM_LOG)) return [];
  return readFileSync(SIM_LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as SentEntry);
}

function recordSent(entry: SentEntry): void {
  mkdirSync(path.dirname(SIM_LOG), { recursive: true });
  appendFileSync(SIM_LOG, `${JSON.stringify(entry)}\n`);
}

function transportFor(user: string, pass: string) {
  return nodemailer.createTransport({
    host: process.env.SIM_SMTP_HOST ?? 'smtp.gmail.com',
    port: Number(process.env.SIM_SMTP_PORT ?? 587),
    secure: false,
    auth: { user, pass },
  });
}

/**
 * Sends one simulated email, trying again when Gmail drops the connection: one
 * hiccup must not end a wave or a 24-hour run (laptop phase, 13 December 2026).
 * The Message-ID stays the same, so if the first attempt did arrive, the
 * platform sees the second as a duplicate. A refused login is not retried.
 */
async function sendPatiently(transport: ReturnType<typeof transportFor>, message: Parameters<ReturnType<typeof transportFor>['sendMail']>[0]): Promise<void> {
  const waits = [15_000, 60_000, 180_000];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await transport.sendMail(message);
      return;
    } catch (error) {
      const { code, responseCode } = error as { code?: string; responseCode?: number };
      const wait = waits[attempt];
      if (wait === undefined || code === 'EAUTH' || (responseCode ?? 0) >= 500) throw error;
      console.log(`  connection problem (${code ?? 'unknown'}); trying again in ${wait / 1_000}s`);
      await sleep(wait);
    }
  }
}

async function withDb<T>(fn: (db: Db, tenantId: string) => Promise<T>): Promise<T> {
  const config = loadConfig();
  const db = createDb(config.databaseUrl);
  try {
    return await fn(db, config.tenantId);
  } finally {
    await db.close();
  }
}

/** The vacancy list and the unlisted units, as the generator needs them. */
async function worldOf(db: Db, tenantId: string) {
  const listings = await db.query<{ code: string; label: string; unit: string }>(
    `SELECT listing_code AS code, property_snapshot->>'label' AS label, unit_reference AS unit FROM s3_listings
      WHERE tenant_id = $1 AND status = 'listed' ORDER BY listing_code`,
    [tenantId],
  );
  const unlisted = await db.query<{ label: string; unit: string }>(
    `SELECT v.label, v.unit_reference AS unit FROM s1_property_lookup_v1 v
      WHERE v.tenant_id = $1 AND v.is_active AND v.unit_reference IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM s3_listings l WHERE l.tenant_id = v.tenant_id AND l.property_id = v.property_id AND l.status = 'listed')
      ORDER BY v.label, v.unit_reference`,
    [tenantId],
  );
  return { listings, unlisted };
}

async function send(): Promise<void> {
  const env = need(['SIM_TENANT_EMAIL', 'SIM_TENANT_PASSWORD']);
  const account = env.SIM_TENANT_EMAIL!;
  const portalAccount = process.env.SIM_PORTAL_EMAIL?.trim() || null;
  const portalPassword = process.env.SIM_PORTAL_PASSWORD?.trim() || null;
  const count = Number(arg('count', '10'));
  const seed = Number(arg('seed', String(Date.now() % 1_000_000_000)));
  const delaySeconds = Math.max(10, Number(arg('delay', '12')));
  if (count > 30) throw new Error('at most 30 emails per wave (ADR-0009 item 4)');
  // A "Send mail as" alias of the simulator account (account+portal@) is sent through
  // that account; Gmail keeps a verified alias as From. A separate account needs its own password.
  const portalIsAlias = portalAccount !== null && plusOf(portalAccount, 'x') === plusOf(account, 'x');
  if (portalAccount && !portalIsAlias && !portalPassword) throw new Error('SIM_PORTAL_EMAIL is set but SIM_PORTAL_PASSWORD is not');

  await withDb(async (db, tenantId) => {
    const s3 = await loadS3Config(db, tenantId);
    const target = s3.inboundAddresses[0]!;
    const redact = redactor({ account, mailbox: process.env.IMAP_USER?.trim() || target });
    if (portalAccount && !s3.portalSenders.some((p) => p.address === portalAccount.toLowerCase())) {
      throw new Error('the portal account is not a registered portal sender: run npm run s3:enable again (it adds SIM_PORTAL_EMAIL)');
    }
    const used = readSimLog().map((e) => Number(e.prospect?.slice(1) ?? 0));
    const world = await worldOf(db, tenantId);
    const scenarios = generateLeasingScenarios({ seed, count, ...world, firstProspect: Math.max(0, ...used), portal: Boolean(portalAccount) });
    if (!portalAccount) console.log('note: SIM_PORTAL_EMAIL is not set; only direct scenarios are sent (one identity, Task 0 outcome B)');

    const direct = transportFor(account, env.SIM_TENANT_PASSWORD!);
    const portal = portalAccount ? (portalIsAlias ? direct : transportFor(portalAccount, portalPassword!)) : null;
    console.log(`sending ${scenarios.length} leasing email(s) to ${redact(target)} (seed ${seed}, ${delaySeconds}s apart)`);
    for (const [index, scenario] of scenarios.entries()) {
      const messageId = `<leasing-sim-${seed}-${index}@operator-platform.test>`;
      const transport = scenario.channel === 'portal' ? portal! : direct;
      await sendPatiently(transport, {
        from: scenario.channel === 'portal' ? { name: 'Listing Portal (simulated)', address: portalAccount! } : { name: 'Prospect (simulated)', address: account },
        ...(scenario.replyTo === 'prospect' && scenario.prospect ? { replyTo: plusOf(account, scenario.prospect) } : {}),
        to: target,
        subject: scenario.subject,
        text: scenario.body,
        messageId,
      });
      recordSent({ type: 'sent', sent_at: new Date().toISOString(), seed, index, message_id: messageId, kind: scenario.kind, channel: scenario.channel, prospect: scenario.prospect, pair: scenario.pair ?? null, expect: scenario.expect });
      console.log(`  ${index + 1}/${scenarios.length} ${scenario.kind.padEnd(20)} ${scenario.prospect ?? '-'} -> expect ${scenario.expect.status}${scenario.expect.reply ? `/${scenario.expect.reply}` : ''}`);
      if (index < scenarios.length - 1) await sleep(delaySeconds * 1_000);
    }
    direct.close();
    if (portal && portal !== direct) portal.close();
    console.log(`recorded in ${path.relative(root, SIM_LOG)}`);
  });
}

type Seen = { status: string; review_reasons: string[]; template: string | null; listing_code: string | null; reply_status: string | null; seconds: number | null; redirect: boolean; lead_id: string | null };

function compare(expect: ScenarioExpectation, seen: Seen): string[] {
  const problems: string[] = [];
  if (seen.status !== expect.status) problems.push(`status ${seen.status}`);
  for (const reason of expect.reasons ?? []) if (!seen.review_reasons.includes(reason)) problems.push(`missing reason ${reason}`);
  if (expect.reply === null && seen.template) problems.push(`unexpected reply ${seen.template}`);
  if (expect.reply && expect.reply !== 'skipped_or_any' && seen.template !== expect.reply) problems.push(`reply ${seen.template ?? 'none'}`);
  if (expect.listingCode && seen.template === 'lead_ack_listing' && seen.listing_code !== expect.listingCode) problems.push(`facts of ${seen.listing_code}`);
  return problems;
}

async function inboxReplies(sentIds: Set<string>): Promise<Map<string, Date>> {
  const env = need(['SIM_TENANT_EMAIL', 'SIM_TENANT_PASSWORD']);
  const client = new ImapFlow({ host: process.env.SIM_IMAP_HOST ?? 'imap.gmail.com', port: 993, secure: true, auth: { user: env.SIM_TENANT_EMAIL!, pass: env.SIM_TENANT_PASSWORD! }, logger: false });
  client.on('error', () => undefined);
  await client.connect();
  const arrived = new Map<string, Date>();
  const lock = await client.getMailboxLock('INBOX', { readOnly: true });
  try {
    const since = new Date(Date.now() - 14 * 24 * 3_600_000);
    const uids = (await client.search({ since }, { uid: true })) || [];
    for await (const message of client.fetch(uids, { envelope: true, internalDate: true }, { uid: true })) {
      const inReplyTo = (message.envelope?.inReplyTo ?? '').replace(/[<>]/g, '').toLowerCase();
      if (inReplyTo && sentIds.has(inReplyTo) && message.internalDate) arrived.set(inReplyTo, new Date(message.internalDate));
    }
  } finally {
    lock.release();
    await client.logout();
  }
  return arrived;
}

async function report(): Promise<void> {
  const sent = readSimLog();
  await withDb(async (db, tenantId) => {
    const byKind: Record<string, { sent: number; arrived: number; as_expected: number; waiting: number }> = {};
    const misses: Record<string, unknown>[] = [];
    const seenById = new Map<string, Seen>();
    for (const entry of sent) {
      const id = entry.message_id.replace(/[<>]/g, '').toLowerCase();
      const rows = await db.query<Seen>(
        `SELECT i.status, i.review_reasons, i.lead_id, i.redirect_sent_at IS NOT NULL AS redirect,
                n.template_key AS template, n.status AS reply_status, i.listing_snapshot->>'listing_code' AS listing_code,
                EXTRACT(EPOCH FROM (n.sent_at - i.received_at))::float AS seconds
           FROM s3_inquiries i
           LEFT JOIN s3_notifications n ON n.inquiry_id = i.id AND n.template_key LIKE 'lead_ack_%'
          WHERE i.tenant_id = $1 AND i.message_id = $2`,
        [tenantId, id],
      );
      const bucket = (byKind[entry.kind] ??= { sent: 0, arrived: 0, as_expected: 0, waiting: 0 });
      bucket.sent += 1;
      const seen = rows[0];
      if (!seen) continue;
      bucket.arrived += 1;
      seenById.set(id, seen);
      if (seen.status === 'received') {
        bucket.waiting += 1;
        continue;
      }
      const problems = compare(entry.expect, seen);
      if (problems.length === 0) bucket.as_expected += 1;
      else misses.push({ kind: entry.kind, seed: entry.seed, index: entry.index, prospect: entry.prospect, problems });
    }

    const pairs = new Map<string, Seen[]>();
    for (const entry of sent) {
      const seen = seenById.get(entry.message_id.replace(/[<>]/g, '').toLowerCase());
      if (entry.pair && seen) pairs.set(entry.pair, [...(pairs.get(entry.pair) ?? []), seen]);
    }
    const pairOf = (s: Seen) => JSON.stringify([s.status, s.template, s.listing_code, [...s.review_reasons].sort()]);
    const differing = [...pairs.entries()].filter(([, members]) => members.length === 2 && new Set(members.map(pairOf)).size > 1).map(([pair]) => pair);

    const timed = [...seenById.values()].filter((s) => s.reply_status === 'sent' && s.seconds !== null).map((s) => s.seconds!).sort((a, b) => a - b);
    const p95 = timed.length === 0 ? null : timed[Math.min(timed.length - 1, Math.ceil(timed.length * 0.95) - 1)]!;
    let inbox: Record<string, unknown> | null = null;
    if (process.argv.includes('--inbox')) {
      const sentAt = new Map(sent.map((e) => [e.message_id.replace(/[<>]/g, '').toLowerCase(), new Date(e.sent_at)]));
      const arrived = await inboxReplies(new Set(sentAt.keys()));
      const delays = [...arrived.entries()].map(([id, at]) => (at.getTime() - sentAt.get(id)!.getTime()) / 1000).sort((a, b) => a - b);
      inbox = {
        replies_found: delays.length,
        within_2_min: delays.filter((d) => d <= 120).length,
        p95_seconds: delays.length === 0 ? null : Math.round(delays[Math.min(delays.length - 1, Math.ceil(delays.length * 0.95) - 1)]!),
      };
    }
    const reconcile = await db.query<{ events: string; inquiries: string }>(
      `SELECT (SELECT count(*) FROM events WHERE tenant_id = $1 AND type = 'leasing.inquiry.received')::text AS events,
              (SELECT count(*) FROM s3_inquiries WHERE tenant_id = $1)::text AS inquiries`,
      [tenantId],
    );
    console.log(
      JSON.stringify(
        {
          sent: sent.length,
          arrived: seenById.size,
          target: 100,
          by_kind: byKind,
          not_as_expected: misses,
          equal_treatment_pairs: { pairs: pairs.size, differing },
          reply_time_from_database: { replies: timed.length, within_2_min: timed.filter((s) => s <= 120).length, p95_seconds: p95 === null ? null : Math.round(p95) },
          reply_time_from_inbox: inbox,
          reconciliation_ac7: { events: Number(reconcile[0]!.events), inquiries: Number(reconcile[0]!.inquiries) },
          note: 'Simulated prospects (ADR-0009). Direct emails share one identity (Task 0 outcome B): after the first, their replies are held by the 24-hour window.',
        },
        null,
        2,
      ),
    );
  });
}

async function chaos(): Promise<void> {
  const which = process.argv[3];
  const env = need(['SIM_TENANT_EMAIL', 'SIM_TENANT_PASSWORD']);
  const account = env.SIM_TENANT_EMAIL!;
  await withDb(async (db, tenantId) => {
    const s3 = await loadS3Config(db, tenantId);
    const transport = transportFor(account, env.SIM_TENANT_PASSWORD!);
    const stamp = Date.now();
    const sendOne = async (index: number, to: string[], subject: string, text: string, kind: string, expect: ScenarioExpectation): Promise<void> => {
      const messageId = `<leasing-chaos-${stamp}-${index}@operator-platform.test>`;
      await sendPatiently(transport, { from: { name: 'Prospect (simulated)', address: account }, to, subject, text, messageId });
      recordSent({ type: 'sent', sent_at: new Date().toISOString(), seed: stamp, index, message_id: messageId, kind, channel: 'direct', prospect: null, pair: null, expect });
    };
    if (which === 'burst') {
      for (let i = 0; i < 10; i += 1) {
        await sendOne(i, [s3.inboundAddresses[0]!], `Question ${i + 1} about the flats`, `Hi, question ${i + 1}: is anything available at Riverside Flats from January?`, 'chaos:burst', { status: 'attached', reply: 'skipped_or_any' });
        if (i < 9) await sleep(30_000);
      }
    } else if (which === 'both-addresses') {
      await sendOne(0, [s3.inboundAddresses[0]!, s3.maintenanceRedirectAddress], 'Flat question, copying maintenance', 'Hi, is HV-4B still available? Copying the maintenance team by mistake.', 'chaos:both-addresses', { status: 'attached', reply: 'skipped_or_any' });
    } else {
      throw new Error('chaos: burst | both-addresses');
    }
    transport.close();
    console.log(`chaos ${which} sent`);
  });
}

try {
  if (mode === 'probe') await probe();
  else if (mode === 'send') await send();
  else if (mode === 'report') await report();
  else if (mode === 'chaos') await chaos();
  else {
    console.error('usage: npm run simulate:leasing -- probe [--wait 240] | send [--count 10] [--seed n] [--delay 12] | report [--inbox] | chaos burst|both-addresses');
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

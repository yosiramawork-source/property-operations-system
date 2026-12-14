/**
 * Simulated vendors and staff for the S4 laptop phase (ADR-0009, S4 plan task 10).
 *
 *   npm run simulate:procurement -- probe [--wait 240]
 *   npm run simulate:procurement -- vendors-csv
 *   npm run simulate:procurement -- run    [--count 3] [--vendors 3] [--deadline 72] [--seed 1]
 *   npm run simulate:procurement -- reply  [--max 20] [--delay 12] [--seed 1] [--hold 0.2] [--revise 0.15]
 *   npm run simulate:procurement -- recycle [--max 3] [--notify]
 *   npm run simulate:procurement -- queue  [--all]
 *   npm run simulate:procurement -- api    GET|POST <route> ['<json body>'] [--as admin]
 *   npm run simulate:procurement -- report [--inbox]
 *   npm run simulate:procurement -- chaos  cross-reply | ignore-reply-to | personal-address | auto-reply
 *                                          | attachments | tricky-prices | both-addresses
 *                                          | revised-before-approve | double-click
 *
 * probe        (a) the operator mailbox sends one email From <mailbox>+procurement@ to the
 *              simulator account; (b) the simulator sends one email from each vendor alias
 *              (SIM_VENDOR_ALIASES) to the procurement address. The headers that ARRIVED are
 *              recorded, with addresses masked. (a) decides `from_address` (ADR-0018 item 4),
 *              (b) whether each simulated vendor keeps its own sender. Probes are marked read.
 *              Run it while `npm run session` is stopped, so no probe becomes work.
 * vendors-csv  writes logs/s4-vendors.csv: made-up vendor names with the aliases as their
 *              addresses, for `npm run vendors` (logs/ is never committed).
 * run          staff, through the JSON API with two tokens (SIM_COORDINATOR_TOKEN,
 *              SIM_ADMIN_TOKEN): records accepted answers for POs the vendor accepted by
 *              email, approves POs waiting for approval, chooses a quote where every vendor
 *              answered or the deadline passed, then sends new requests for open work orders.
 * reply        vendors: reads S4's emails in the simulator inbox and answers each invitation
 *              once from the alias it was sent to, in its thread (src/dev/quote-scenarios.ts,
 *              seeded); --hold leaves a share of invitations until their reminder arrives;
 *              --revise sends a corrected price after some recorded quotes; accepts each PO.
 *              Requests listed in logs/procurement-hold.txt (one RFQ code per line) are held
 *              whole: none of their invitations is answered before its reminder arrives
 *              (AC-6, chaos #5 and #6).
 * recycle      staff cancels open requests that every vendor has answered and that have no
 *              live PO (never a held one), with a written reason, so their work orders can get
 *              another quote round: the laptop phase needs about 35 requests and S1 has few
 *              open work orders. --notify also sends the "request closed" emails.
 * queue        staff works the S4 queue for messages the simulator itself sent, by a fixed rule:
 *              PO answers, refusals and late quotes are closed with their reason; conditional,
 *              hourly, estimate and two-price answers are closed as vendor_question (staff asks
 *              the vendor for one firm price); a scanned PDF or a revised price is recorded with
 *              the total the simulator wrote. Anything else (chaos, unknown sender, mismatch)
 *              stays for the owner, unless --all: then a message not from the invited
 *              address is closed as not_related and any other as vendor_question. Approving a PO is refused while the vendor has an open
 *              message, so the queue must move for POs to go out.
 * api          one call to the internal API as the simulated coordinator (or --as admin), for
 *              the chaos cases done by hand (routes under /internal/procurement/, and
 *              /internal/requests/ of S1 for S4-C9); the token is never printed.
 * report       compares what S4 did with each reply's expectation (src/dev/procurement-sim.ts),
 *              AC-4 (no wrong automatic price), AC-7 (events = messages), AC-14 (95% within
 *              5 minutes); with --inbox also AC-2 (no S4 email twice) and AC-8 (one recipient).
 * chaos        the email cases of the S4 chaos catalogue (runbook §5). The cases that stop a
 *              process are done by hand.
 *
 * Gmail limits (ADR-0009 item 4) are shared with S1–S3: at most about 30 emails per wave,
 * 10 seconds apart, about 100 a day in total. Output and logs show <akun> and <mailbox>
 * instead of the owner's addresses; the simulation log keeps alias tags (vendora), never
 * an address. Never sends to the +leasing address.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject } from 'mailparser';
import nodemailer from 'nodemailer';
import { plusOf, redactor, summarizeAuth, type AuthSummary } from '../src/dev/leasing-probe.ts';
import { buildPdf, linesToPdf } from '../src/dev/pdf-writer.ts';
import { chooseQuote, judgeLive, plusTag, replyTo, s4MailKind, spamByKind, withinShare, type ApiQuote, type LiveVerdict, type ReceivedS4Mail } from '../src/dev/procurement-sim.ts';
import { QUOTE_SCENARIO_KINDS, generateQuoteScenarios, scenarioOf, type QuoteScenario, type QuoteScenarioKind } from '../src/dev/quote-scenarios.ts';
import { loadConfig } from '../src/platform/config.ts';
import { normalizeMessageId } from '../src/platform/adapters/email/normalize.ts';
import { createDb } from '../src/platform/state/db.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file here: rely on the environment.
}

const root = path.resolve(import.meta.dirname, '..');
const LOG = path.join(root, 'logs', 'procurement-simulation.jsonl');
const HOLD = path.join(root, 'logs', 'procurement-hold.txt');
const PROBE_LOG = path.join(root, 'logs', 'procurement-probe.jsonl');
const mode = process.argv[2];
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}
function need(names: string[]): Record<string, string> {
  const missing = names.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) throw new Error(`set ${missing.join(', ')} in .env (values are never printed)`);
  return Object.fromEntries(names.map((name) => [name, process.env[name]!.trim()]));
}
function list(value: string | undefined): string[] {
  return (value ?? '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
}
function addresses(value: AddressObject | AddressObject[] | undefined): string[] {
  const objects = value ? (Array.isArray(value) ? value : [value]) : [];
  return objects.flatMap((o) => o.value.map((entry) => (entry.address ?? '').toLowerCase())).filter(Boolean);
}
/** A number in [0, 1) from a string, so "hold this invitation" is the same decision on every run. */
function stableShare(text: string): number {
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash / 4294967296;
}

// ---------------------------------------------------------------- the simulation log

type ReplyEntry = { type: 'reply'; at: string; seed: number; scenario: string; kind: QuoteScenarioKind; code: string; vendor: string | null; message_id: string; invite_message_id: string; expected: QuoteScenario['expected']; folder?: 'inbox' | 'spam' };
type PoAnswerEntry = { type: 'po_answer'; at: string; po_code: string; vendor: string | null; message_id: string; po_message_id: string; folder?: 'inbox' | 'spam' };
type ChaosEntry = { type: 'chaos'; at: string; name: string; case: string; code: string; vendor: string | null; message_id: string; expect: string };
type StaffEntry = { type: 'staff'; at: string; action: string; code: string; result: string };
type LogEntry = ReplyEntry | PoAnswerEntry | ChaosEntry | StaffEntry;

function readLog(): LogEntry[] {
  if (!existsSync(LOG)) return [];
  return readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as LogEntry);
}
function record(entry: LogEntry): void {
  mkdirSync(path.dirname(LOG), { recursive: true });
  appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
}

// ---------------------------------------------------------------- mail

type Sim = { account: string; password: string; aliases: string[]; mailbox: string; procurement: string; redact: (text: string) => string };

function simulator(): Sim {
  const env = need(['SIM_TENANT_EMAIL', 'SIM_TENANT_PASSWORD', 'IMAP_USER']);
  const aliases = list(process.env.SIM_VENDOR_ALIASES);
  const mailbox = env.IMAP_USER!.toLowerCase();
  return {
    account: env.SIM_TENANT_EMAIL!.toLowerCase(),
    password: env.SIM_TENANT_PASSWORD!,
    aliases,
    mailbox,
    procurement: plusOf(mailbox, 'procurement'),
    redact: redactor({ account: env.SIM_TENANT_EMAIL!, mailbox }),
  };
}

function simTransport(sim: Sim) {
  return nodemailer.createTransport({
    host: process.env.SIM_SMTP_HOST ?? 'smtp.gmail.com',
    port: Number(process.env.SIM_SMTP_PORT ?? 587),
    secure: false,
    auth: { user: sim.account, pass: sim.password },
  });
}

function imap(host: string, user: string, pass: string): ImapFlow {
  const client = new ImapFlow({ host, port: Number(process.env.IMAP_PORT ?? 993), secure: true, auth: { user, pass }, logger: false });
  client.on('error', (error: Error) => console.error(`imap: ${error.message}`));
  return client;
}
const simImap = (sim: Sim): ImapFlow => imap(process.env.SIM_IMAP_HOST ?? 'imap.gmail.com', sim.account, sim.password);
const systemImap = (): ImapFlow => {
  const env = need(['IMAP_HOST', 'IMAP_USER', 'IMAP_PASSWORD']);
  return imap(env.IMAP_HOST!, env.IMAP_USER!, env.IMAP_PASSWORD!);
};

/** S4's emails in the simulator inbox and its Spam folder over the last `days` days, oldest first. */
async function s4MailIn(sim: Sim, days = 14): Promise<ReceivedS4Mail[]> {
  const client = simImap(sim);
  await client.connect();
  const found: (ReceivedS4Mail & { date: number })[] = [];
  try {
    const spam = (await client.list()).find((f) => f.specialUse === '\\Junk')?.path;
    const places = [{ path: 'INBOX', folder: 'inbox' as const }, ...(spam ? [{ path: spam, folder: 'spam' as const }] : [])];
    for (const place of places) {
      const lock = await client.getMailboxLock(place.path);
      try {
        const uids = (await client.search({ since: new Date(Date.now() - days * 86_400_000) }, { uid: true })) || [];
        if (uids.length === 0) continue;
        for await (const message of client.fetch(uids, { envelope: true, internalDate: true }, { uid: true })) {
          const envelope = message.envelope;
          const kind = s4MailKind(envelope?.subject);
          if (!envelope || !kind || !envelope.messageId) continue;
          const first = (list: { address?: string }[] | undefined): string => (list?.[0]?.address ?? '').toLowerCase();
          const replyAddress = first(envelope.replyTo);
          const date = message.internalDate ? new Date(message.internalDate).getTime() : 0;
          found.push({ ...kind, subject: envelope.subject!, messageId: envelope.messageId, to: first(envelope.to), from: first(envelope.from), replyTo: replyAddress || null, folder: place.folder, date });
        }
      } finally {
        lock.release();
      }
    }
  } finally {
    await client.logout();
  }
  return found.sort((a, b) => a.date - b.date).map(({ date: _date, ...mail }) => mail);
}

type Outbound = { from: string; to: string | string[]; subject: string; text: string; messageId: string; inReplyTo?: string; references?: string; headers?: Record<string, string>; attachments?: { filename: string; content: Buffer; contentType: string }[] };

async function sendAll(sim: Sim, mails: Outbound[], delaySeconds: number, onSent: (mail: Outbound) => void): Promise<void> {
  if (mails.length > 30) throw new Error('at most 30 emails per wave (ADR-0009 item 4)');
  const leasing = plusOf(sim.mailbox, 'leasing');
  const transport = simTransport(sim);
  try {
    for (const [index, mail] of mails.entries()) {
      const recipients = Array.isArray(mail.to) ? mail.to : [mail.to];
      if (recipients.some((r) => r.toLowerCase() === leasing)) throw new Error('refusing to send to the +leasing address (the S3 report is fixed)');
      await transport.sendMail({ ...mail });
      onSent(mail);
      console.log(`  ${index + 1}/${mails.length} from ${sim.redact(mail.from)} to ${recipients.map(sim.redact).join(', ')}: ${mail.subject}`);
      if (index < mails.length - 1) await sleep(Math.max(10, delaySeconds) * 1_000);
    }
  } finally {
    transport.close();
  }
}

const newMessageId = (tag: string): string => `<s4sim.${tag}.${Date.now()}.${Math.floor(Math.random() * 1e6)}@sim.local>`;

/** The scenario as an email: its body and its PDF, as a vendor would send it. */
function scenarioMail(mail: ReceivedS4Mail, scenario: QuoteScenario, overrides: { from?: string; to?: string; subject?: string } = {}): Outbound {
  const reply = replyTo(mail, { text: scenario.body, messageId: newMessageId(scenario.id), ...overrides });
  const attachments = scenario.pdf
    ? [
        {
          filename: scenario.pdf.filename,
          content: 'scan' in scenario.pdf ? buildPdf([{ rects: [{ x: 50, y: 300, width: 400, height: 300 }] }]) : linesToPdf(scenario.pdf.lines),
          contentType: 'application/pdf',
        },
      ]
    : [];
  return { ...reply, attachments };
}

// ---------------------------------------------------------------- probe

type ProbeFound = { folder: string; from: string | null; originalFrom: string | null; auth: AuthSummary };

/** Finds each Message-ID in the inbox or Spam, every 15 s until found or the wait is over, and marks it read. */
async function findProbes(client: ImapFlow, ids: string[], waitSeconds: number): Promise<(ProbeFound | null)[]> {
  await client.connect();
  const found: (ProbeFound | null)[] = ids.map(() => null);
  try {
    const folders = await client.list();
    const spam = folders.find((f) => f.specialUse === '\\Junk')?.path;
    const places = [{ path: 'INBOX', folder: 'inbox' }, ...(spam ? [{ path: spam, folder: 'spam' }] : [])];
    const gmail = client.capabilities.has('X-GM-EXT-1');
    const deadline = Date.now() + waitSeconds * 1_000;
    while (found.some((f) => f === null)) {
      for (const place of places) {
        const lock = await client.getMailboxLock(place.path);
        try {
          for (const [i, id] of ids.entries()) {
            if (found[i]) continue;
            const bare = id.replace(/[<>]/g, '');
            const uids = (await client.search(gmail ? { gmraw: `rfc822msgid:${bare}` } : { header: { 'message-id': bare } }, { uid: true })) || [];
            const uid = uids[0];
            if (uid === undefined) continue;
            const fetched = await client.fetchOne(String(uid), { source: true }, { uid: true });
            if (!fetched || !fetched.source) continue;
            const mail = await simpleParser(fetched.source);
            const line = (key: string): string | null => mail.headerLines.find((h) => h.key === key)?.line ?? null;
            const original = line('x-google-original-from');
            found[i] = {
              folder: place.folder,
              from: addresses(mail.from)[0] ?? null,
              originalFrom: original ? (original.match(/<([^>]+)>/)?.[1] ?? original.replace(/^[^:]+:\s*/, '')).trim().toLowerCase() : null,
              auth: summarizeAuth(line('authentication-results')),
            };
            await client.messageFlagsAdd([uid], ['\\Seen'], { uid: true });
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

async function probe(): Promise<void> {
  const sim = simulator();
  const smtp = loadConfig().mail.smtp;
  if (!smtp) throw new Error('set SMTP_HOST and SMTP_FROM: the probe sends one email from the operator mailbox');
  if (sim.aliases.length === 0) throw new Error('set SIM_VENDOR_ALIASES (the simulator account\'s "Send mail as" aliases, comma separated)');
  const waitSeconds = Number(arg('wait', '240'));
  const stamp = Date.now();

  // (a) Does Gmail keep From <mailbox>+procurement@ on what the operator sends?
  const operatorId = `<s4probe.operator.${stamp}@sim.local>`;
  const operator = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.password ?? '' } } : {}),
  });
  await operator.sendMail({ from: sim.procurement, to: sim.account, subject: `S4 probe ${stamp} (operator)`, text: 'S4 alias probe. Safe to ignore.', messageId: operatorId });
  operator.close();
  console.log(`probe ${stamp}: (a) sent From ${sim.redact(sim.procurement)} to ${sim.redact(sim.account)}`);

  // (b) Does each vendor alias arrive as itself?
  const vendorIds = sim.aliases.map((alias) => `<s4probe.${plusTag(alias) ?? 'plain'}.${stamp}@sim.local>`);
  await sendAll(
    sim,
    sim.aliases.map((alias, i) => ({ from: alias, to: sim.procurement, subject: `S4 probe ${stamp} (${plusTag(alias)})`, text: 'S4 alias probe. Safe to ignore.', messageId: vendorIds[i]! })),
    10,
    () => undefined,
  );

  const [operatorFound] = await findProbes(simImap(sim), [operatorId], waitSeconds);
  const vendorFound = await findProbes(systemImap(), vendorIds, waitSeconds);
  const intact = (found: ProbeFound | null | undefined, expected: string): boolean => !!found && found.from === expected && !found.originalFrom;
  const result = {
    probe: stamp,
    at: new Date().toISOString(),
    operator_from_alias: {
      sent: sim.redact(sim.procurement),
      received: operatorFound ? { ...operatorFound, from: operatorFound.from ? sim.redact(operatorFound.from) : null, originalFrom: operatorFound.originalFrom ? sim.redact(operatorFound.originalFrom) : null } : null,
      intact: intact(operatorFound, sim.procurement),
    },
    vendor_aliases: sim.aliases.map((alias, i) => ({
      tag: plusTag(alias),
      received: vendorFound[i] ? { folder: vendorFound[i]!.folder, from_tag: vendorFound[i]!.from ? plusTag(vendorFound[i]!.from!) : null, rewritten: !!vendorFound[i]!.originalFrom, auth: vendorFound[i]!.auth } : null,
      intact: intact(vendorFound[i], alias),
    })),
  };
  mkdirSync(path.dirname(PROBE_LOG), { recursive: true });
  appendFileSync(PROBE_LOG, `${JSON.stringify(result)}\n`);
  console.log(JSON.stringify(result, null, 2));
  console.log(
    `\n(a) From alias ${result.operator_from_alias.intact ? 'arrives intact: run `npm run s4:enable -- --actor "<you>" --from-alias`' : 'is NOT intact: keep from_address empty (ADR-0018 item 4)'}` +
      `\n(b) vendor aliases intact: ${result.vendor_aliases.filter((v) => v.intact).length}/${sim.aliases.length}` +
      `\nrecorded in ${path.relative(root, PROBE_LOG)}`,
  );
}

function vendorsCsv(): void {
  const sim = simulator();
  if (sim.aliases.length === 0) throw new Error('set SIM_VENDOR_ALIASES first');
  const names = ['Atlas Plumbing (sim)', 'Beacon Electrical (sim)', 'Cedar Handyman (sim)', 'Delta Cooling (sim)', 'Ember Roofing (sim)', 'Fern Painting (sim)'];
  if (sim.aliases.length > names.length) throw new Error(`at most ${names.length} vendor aliases`);
  const rows = ['name,aliases,emails', ...sim.aliases.map((alias, i) => `${names[i]},${names[i]!.replace(' (sim)', '')},${alias}`)];
  const file = path.join(root, 'logs', 's4-vendors.csv');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${rows.join('\n')}\n`);
  console.log(`wrote ${path.relative(root, file)} with ${sim.aliases.length} vendors. Next:\n  npm run vendors -- ${path.relative(root, file)}\n  npm run vendors -- ${path.relative(root, file)} --apply --actor "<you>"`);
}

// ---------------------------------------------------------------- staff, through the JSON API

const API = (process.env.SIM_API_URL ?? `http://127.0.0.1:${process.env.INTERNAL_API_PORT ?? 8787}`).replace(/\/$/, '');

async function api<T>(method: 'GET' | 'POST', route: string, token: string, body?: unknown): Promise<{ status: number; data: T }> {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: (await response.json().catch(() => ({}))) as T };
}

type RfqDetail = {
  rfq: { id: string; reference_code: string; status: string; deadline_at: string | null };
  invitations: { id: string; code: string; status: string; vendor_email: string; first_reply_at: string | null }[];
  quotes: (ApiQuote & { code: string })[];
  list_version: string;
  clearly_cheapest: { quoteId: string | null };
  purchase_orders: { id: string; reference_code: string; status: string; rfq_vendor_id: string; sent_at: string | null }[];
};

const SCOPES: Record<string, string> = {
  plumbing: 'Fix a dripping kitchen tap and check the valves under the sink. Supply any washers or cartridge needed.',
  electrical: 'Replace a faulty power point in the living room and test the circuit. Provide a compliance certificate.',
  hvac: 'Service the split system air conditioner in the bedroom: clean filters, check gas and drainage.',
  appliance: 'Inspect and repair the built-in oven that does not heat. Quote parts and labour.',
};
const scopeFor = (category: string): string =>
  SCOPES[category] ?? 'Inspect and repair the reported fault in the unit. Quote the full price for parts and labour, including tax.';

async function run(): Promise<void> {
  const env = need(['SIM_COORDINATOR_TOKEN', 'SIM_ADMIN_TOKEN']);
  const coordinator = env.SIM_COORDINATOR_TOKEN!;
  const admin = env.SIM_ADMIN_TOKEN!;
  const sim = simulator();
  const count = Number(arg('count', '3'));
  const perRequest = Math.min(3, Math.max(1, Number(arg('vendors', '3'))));
  const deadline = Number(arg('deadline', '72'));
  const seed = Number(arg('seed', '1'));
  const log = readLog();
  const note = (action: string, code: string, result: string): void => {
    record({ type: 'staff', at: new Date().toISOString(), action, code, result });
    console.log(`  ${action.padEnd(8)} ${code}: ${result}`);
  };

  const rfqs = (await api<{ rfqs: { id: string; status: string }[] }>('GET', '/internal/procurement/rfqs', coordinator)).data.rfqs ?? [];
  const accepted = new Set(log.filter((e): e is PoAnswerEntry => e.type === 'po_answer').map((e) => e.po_code));
  for (const summary of rfqs.filter((r) => r.status === 'open' || r.status === 'completed')) {
    const detail = (await api<RfqDetail>('GET', `/internal/procurement/rfqs/${summary.id}`, coordinator)).data;
    for (const po of detail.purchase_orders ?? []) {
      if (po.status === 'sent' && accepted.has(po.reference_code)) {
        const answer = await api('POST', `/internal/procurement/pos/${po.id}/answer`, coordinator, { answer: 'accepted', note: 'simulator: vendor accepted by email' });
        note('answer', po.reference_code, String(answer.status));
      }
      if (po.status === 'pending_approval') {
        const approved = await api('POST', `/internal/procurement/pos/${po.id}/approve`, admin);
        note('approve', po.reference_code, String(approved.status));
      }
    }
    if (detail.rfq.status !== 'open' || (detail.purchase_orders ?? []).some((p) => ['pending_approval', 'approved', 'sent', 'accepted'].includes(p.status))) continue;
    const waiting = detail.invitations.filter((i) => i.status === 'sent' && !i.first_reply_at);
    const past = detail.rfq.deadline_at !== null && new Date(detail.rfq.deadline_at).getTime() < Date.now();
    if (waiting.length > 0 && !past) continue;
    const choice = chooseQuote(detail.quotes, detail.clearly_cheapest);
    if (!choice) continue;
    const selected = await api<{ poId?: string }>('POST', `/internal/procurement/rfqs/${summary.id}/select`, coordinator, {
      quote_id: choice.quoteId,
      amount_minor: choice.amountMinor,
      tax_basis: choice.taxBasis,
      ...(choice.startDate ? { start_date: choice.startDate } : {}),
      ...(choice.reason ? { reason: choice.reason } : {}),
      list_version: detail.list_version,
    });
    note('select', detail.rfq.reference_code, String(selected.status));
  }

  const orders = (await api<{ work_orders: { work_order_id: string; reference_code: string; issue_category: string; eligible: boolean; rfq_id: string | null }[] }>('GET', '/internal/procurement/work-orders', coordinator)).data.work_orders ?? [];
  const vendors = ((await api<{ vendors: { vendor_id: string; emails: string[] }[] }>('GET', '/internal/procurement/vendors', coordinator)).data.vendors ?? [])
    .map((v) => ({ vendorId: v.vendor_id, email: v.emails.find((e) => sim.aliases.includes(e)) }))
    .filter((v): v is { vendorId: string; email: string } => v.email !== undefined);
  if (vendors.length === 0) throw new Error('no S2 vendor has a simulator alias: run vendors-csv and import it first');
  const open = orders.filter((o) => o.eligible && o.rfq_id === null).slice(0, count);
  if (open.length === 0 && count > 0) console.log('  no open work order waits for a vendor: run the S1 simulator (npm run simulate) first');
  for (const [index, order] of open.entries()) {
    const start = (seed + index) % vendors.length;
    const chosen = [...vendors.slice(start), ...vendors.slice(0, start)].slice(0, perRequest);
    const draft = await api<{ rfq_id?: string; code?: string; message?: string }>('POST', '/internal/procurement/rfqs', coordinator, {
      work_order_id: order.work_order_id,
      scope: scopeFor(order.issue_category),
      vendors: chosen.map((v) => ({ vendor_id: v.vendorId, email: v.email })),
    });
    if (draft.status !== 200 || !draft.data.rfq_id) {
      note('draft', order.reference_code, `${draft.status} ${draft.data.message ?? ''}`.trim());
      continue;
    }
    const sent = await api('POST', `/internal/procurement/rfqs/${draft.data.rfq_id}/send`, coordinator, { deadline_hours: deadline });
    note('send', draft.data.code ?? order.reference_code, String(sent.status));
  }
}

async function recycle(): Promise<void> {
  const coordinator = need(['SIM_COORDINATOR_TOKEN']).SIM_COORDINATOR_TOKEN!;
  const max = Number(arg('max', '3'));
  const notify = process.argv.includes('--notify');
  const held = heldRequests();
  const rfqs = (await api<{ rfqs: { id: string; status: string }[] }>('GET', '/internal/procurement/rfqs', coordinator)).data.rfqs ?? [];
  let cancelled = 0;
  for (const summary of rfqs.filter((r) => r.status === 'open')) {
    if (cancelled >= max) break;
    const detail = (await api<RfqDetail>('GET', `/internal/procurement/rfqs/${summary.id}`, coordinator)).data;
    if (held.includes(detail.rfq.reference_code)) continue;
    if ((detail.purchase_orders ?? []).some((p) => ['pending_approval', 'approved', 'sent', 'accepted'].includes(p.status))) continue;
    if (detail.invitations.some((i) => i.status === 'sent' && !i.first_reply_at)) continue;
    const result = await api('POST', `/internal/procurement/rfqs/${summary.id}/cancel`, coordinator, {
      reason: 'Simulator (laptop phase): every vendor answered; cancelled so the work order can get another quote round.',
    });
    record({ type: 'staff', at: new Date().toISOString(), action: 'cancel', code: detail.rfq.reference_code, result: String(result.status) });
    console.log(`  cancel   ${detail.rfq.reference_code}: ${result.status}`);
    if (result.status === 200) cancelled += 1;
    if (notify && result.status === 200) {
      const closed = await api('POST', `/internal/procurement/rfqs/${summary.id}/close`, coordinator);
      record({ type: 'staff', at: new Date().toISOString(), action: 'close', code: detail.rfq.reference_code, result: String(closed.status) });
      console.log(`  close    ${detail.rfq.reference_code}: ${closed.status}`);
    }
  }
  if (cancelled === 0) console.log('  nothing to cancel: no open request has every vendor answered');
}

async function workQueue(): Promise<void> {
  const coordinator = need(['SIM_COORDINATOR_TOKEN']).SIM_COORDINATOR_TOKEN!;
  const config = loadConfig();
  const db = createDb(config.databaseUrl);
  const all = process.argv.includes('--all');
  const byMessage = new Map(readLog().filter((e): e is ReplyEntry => e.type === 'reply').map((e) => [normalizeMessageId(e.message_id), e]));
  try {
    const open = await db.query<{ id: string; message_id: string; review_reasons: string[]; rfq_vendor_id: string | null }>(
      `SELECT m.id, m.message_id, m.review_reasons, m.rfq_vendor_id FROM s4_messages m
        WHERE m.tenant_id = $1 AND m.status = 'needs_review' ORDER BY m.received_at`,
      [config.tenantId],
    );
    let decided = 0;
    for (const m of open) {
      const entry = byMessage.get(m.message_id);
      const reasons = new Set(m.review_reasons);
      let body: { decision: 'edit' | 'reject'; payload: Record<string, unknown> } | null = null;
      if (reasons.has('po_answer')) body = { decision: 'reject', payload: { reason_code: 'po_answer', note: 'Simulated staff: the vendor answered the PO; recorded on the PO page.' } };
      else if (reasons.has('vendor_declined')) body = { decision: 'reject', payload: { reason_code: 'vendor_declined', ...(m.rfq_vendor_id ? { rfq_vendor_id: m.rfq_vendor_id } : {}), note: 'Simulated staff: the vendor declined.' } };
      else if (reasons.has('rfq_not_open')) body = { decision: 'reject', payload: { reason_code: 'late_quote', note: 'Simulated staff: the request is no longer open.' } };
      else if (entry && ['estimate', 'conditional', 'hourly', 'two_options', 'question'].includes(entry.kind)) body = { decision: 'reject', payload: { reason_code: 'vendor_question', note: 'Simulated staff: asked the vendor by phone for one firm price.' } };
      else if (entry && ['scan_pdf', 'revised'].includes(entry.kind) && entry.expected.totalMinor && m.rfq_vendor_id) {
        body = { decision: 'edit', payload: { rfq_vendor_id: m.rfq_vendor_id, total_minor: entry.expected.totalMinor, tax_status: 'included', note: `Simulated staff: read the ${entry.kind === 'scan_pdf' ? 'scanned PDF' : 'revised price'} and typed the total.` } };
      }
      if (!body && all) {
        body = ['sender_mismatch', 'unknown_sender', 'reference_conflict', 'address_only'].some((r) => reasons.has(r))
          ? { decision: 'reject', payload: { reason_code: 'not_related', note: 'Simulated staff: not from the invited address; asked the vendor to answer from it.' } }
          : { decision: 'reject', payload: { reason_code: 'vendor_question', note: 'Simulated staff: asked the vendor for a readable quote with one firm total.' } };
      }
      if (!body) continue;
      const result = await api<{ error?: string }>('POST', `/internal/procurement/messages/${m.id}/decision`, coordinator, body);
      const label = `${body.decision}${body.payload.reason_code ? `:${String(body.payload.reason_code)}` : ''}`;
      record({ type: 'staff', at: new Date().toISOString(), action: `queue ${label}`, code: entry?.code ?? m.id, result: String(result.status) });
      console.log(`  ${label.padEnd(24)} ${entry?.code ?? m.id}: ${result.status}${result.data.error ? ` ${result.data.error}` : ''}`);
      if (result.status === 200) decided += 1;
    }
    console.log(`  decided ${decided}; left for the owner: ${open.length - decided}`);
  } finally {
    await db.close();
  }
}

async function apiCall(): Promise<void> {
  const env = need(['SIM_COORDINATOR_TOKEN', 'SIM_ADMIN_TOKEN']);
  const token = arg('as', 'coordinator') === 'admin' ? env.SIM_ADMIN_TOKEN! : env.SIM_COORDINATOR_TOKEN!;
  const method = (process.argv[3] ?? 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const route = process.argv[4] ?? '';
  // S4 routes, plus the S1 request routes a coordinator uses in chaos S4-C9 (assign or close).
  if (!route.startsWith('/internal/procurement/') && !route.startsWith('/internal/requests/')) {
    throw new Error('route must start with /internal/procurement/ or /internal/requests/');
  }
  const raw = process.argv[5];
  const body = method === 'POST' ? (raw && !raw.startsWith('--') ? JSON.parse(raw) : {}) : undefined;
  const result = await api<unknown>(method, route, token, body);
  console.log(JSON.stringify({ status: result.status, data: result.data }, null, 2));
}

// ---------------------------------------------------------------- vendors

function heldRequests(): string[] {
  return existsSync(HOLD) ? readFileSync(HOLD, 'utf8').split('\n').map((line) => line.trim().toUpperCase()).filter(Boolean) : [];
}

async function reply(): Promise<void> {
  const sim = simulator();
  const max = Math.min(30, Number(arg('max', '20')));
  const delay = Number(arg('delay', '12'));
  const seed = Number(arg('seed', '1'));
  const hold = Number(arg('hold', '0.2'));
  const revise = Number(arg('revise', '0.15'));
  const heldRfqs = heldRequests();
  const log = readLog();
  const replies = log.filter((e): e is ReplyEntry => e.type === 'reply');
  const answeredInvites = new Set(replies.map((e) => normalizeMessageId(e.invite_message_id)));
  const revised = new Set(replies.filter((e) => e.kind === 'revised').map((e) => e.code));
  const answeredPos = new Set(log.filter((e): e is PoAnswerEntry => e.type === 'po_answer').map((e) => e.po_code));
  const mail = await s4MailIn(sim);
  const reminded = new Set(mail.filter((m) => m.kind === 'reminder').map((m) => m.code));
  const closed = new Set(mail.filter((m) => m.kind === 'rfq_closed').map((m) => m.code));
  // A first reply is never a "revised" quote; corrections are sent below, after a recorded one.
  const firstKinds = QUOTE_SCENARIO_KINDS.filter((kind) => kind !== 'revised');
  const fresh = generateQuoteScenarios({ seed: seed + replies.length, count: max, firstId: replies.length + 1, kinds: firstKinds });

  const outgoing: { mail: Outbound; entry: LogEntry }[] = [];
  for (const m of mail) {
    if (outgoing.length >= max) break;
    if (m.kind === 'invite' && !answeredInvites.has(normalizeMessageId(m.messageId)) && !closed.has(m.code)) {
      // Some vendors only answer after the reminder (the PRD's "answered after reminder").
      const heldWhole = heldRfqs.some((code) => m.code.startsWith(`${code}-`));
      if ((heldWhole || stableShare(m.code) < hold) && !reminded.has(m.code)) continue;
      const scenario = fresh[outgoing.length]!;
      const out = scenarioMail(m, scenario);
      outgoing.push({ mail: out, entry: { type: 'reply', at: '', seed, scenario: scenario.id, kind: scenario.kind, code: m.code, vendor: plusTag(m.to), message_id: out.messageId, invite_message_id: m.messageId, expected: scenario.expected, folder: m.folder } });
    }
    if (m.kind === 'po_issue' && !answeredPos.has(m.code)) {
      const out = { ...replyTo(m, { text: `Hi,\n\nWe accept ${m.code} and will start on Monday morning.\n\nThanks`, messageId: newMessageId(`po.${m.code}`) }) };
      outgoing.push({ mail: out, entry: { type: 'po_answer', at: '', po_code: m.code, vendor: plusTag(m.to), message_id: out.messageId, po_message_id: m.messageId, folder: m.folder } });
    }
  }
  // A corrected price after some recorded quotes, while the request is still open.
  for (const entry of replies) {
    if (outgoing.length >= max) break;
    if (entry.expected.status !== 'recorded' || revised.has(entry.code) || closed.has(entry.code) || stableShare(`revise:${entry.code}`) >= revise) continue;
    const invite = mail.find((m) => m.kind === 'invite' && normalizeMessageId(m.messageId) === normalizeMessageId(entry.invite_message_id));
    if (!invite) continue;
    const amount = (entry.expected.totalMinor ?? 40_000) + 5_000;
    const scenario = scenarioOf('revised', `q${String(replies.length + outgoing.length + 1).padStart(3, '0')}`, amount, 'The team', 'do the job');
    const out = scenarioMail(invite, scenario);
    revised.add(entry.code);
    outgoing.push({ mail: out, entry: { type: 'reply', at: '', seed, scenario: scenario.id, kind: 'revised', code: entry.code, vendor: plusTag(invite.to), message_id: out.messageId, invite_message_id: invite.messageId, expected: scenario.expected } });
  }
  if (outgoing.length === 0) {
    console.log('nothing to answer: no new invitation or purchase order in the simulator inbox');
    return;
  }
  console.log(`answering ${outgoing.length} email(s), ${Math.max(10, delay)} s apart`);
  await sendAll(sim, outgoing.map((o) => o.mail), delay, (sent) => {
    const item = outgoing.find((o) => o.mail === sent)!;
    record({ ...item.entry, at: new Date().toISOString() } as LogEntry);
  });
}

// ---------------------------------------------------------------- report

async function report(): Promise<void> {
  const config = loadConfig();
  const db = createDb(config.databaseUrl);
  const log = readLog();
  try {
    const replies = log.filter((e): e is ReplyEntry => e.type === 'reply');
    const verdicts: Record<string, Record<LiveVerdict, number>> = {};
    const failures: string[] = [];
    const seconds: number[] = [];
    for (const entry of replies) {
      const rows = await db.query<{ status: string; review_reasons: string[]; received_at: Date; processed_at: Date | null; total_minor: string | null; recorded_by: string | null }>(
        `SELECT m.status, m.review_reasons, m.received_at, m.processed_at, q.total_minor, q.recorded_by
           FROM s4_messages m LEFT JOIN s4_quotes q ON q.message_id = m.id
          WHERE m.tenant_id = $1 AND m.message_id = $2`,
        [config.tenantId, normalizeMessageId(entry.message_id)],
      );
      const row = rows[0];
      const verdict = judgeLive(
        entry.expected,
        row ? { status: row.status, reviewReasons: row.review_reasons, quoteTotalMinor: row.total_minor === null ? null : Number(row.total_minor), recordedBy: row.recorded_by } : null,
        (Date.now() - new Date(entry.at).getTime()) / 60_000,
      );
      verdicts[entry.kind] ??= { as_expected: 0, pending: 0, missing: 0, wrong_price: 0, recorded_unexpectedly: 0, queued_unexpectedly: 0, other_reasons: 0 };
      verdicts[entry.kind]![verdict] += 1;
      if (verdict === 'wrong_price' || verdict === 'recorded_unexpectedly' || verdict === 'missing') failures.push(`${entry.scenario} ${entry.kind} ${entry.code}: ${verdict}`);
      if (row?.processed_at) seconds.push((new Date(row.processed_at).getTime() - new Date(row.received_at).getTime()) / 1_000);
    }
    const reconciliation = await db.query<{ events: number; messages: number }>(
      `SELECT (SELECT count(*)::int FROM events WHERE tenant_id = $1 AND type = 'procurement.message.received') AS events,
              (SELECT count(*)::int FROM s4_messages WHERE tenant_id = $1) AS messages`,
      [config.tenantId],
    );
    const audit = await db.query<{ kind: string }>(
      `SELECT 'po' AS kind FROM s4_purchase_orders WHERE tenant_id = $1 AND status IN ('pending_approval','approved','sent','accepted') GROUP BY work_order_id HAVING count(*) > 1
       UNION ALL SELECT 'rfq' FROM s4_rfqs WHERE tenant_id = $1 AND status <> 'cancelled' GROUP BY work_order_id HAVING count(*) > 1
       UNION ALL SELECT 'sent_without_approval' FROM s4_purchase_orders WHERE tenant_id = $1 AND sent_at IS NOT NULL AND approved_at IS NULL`,
      [config.tenantId],
    );
    console.log('S4 simulation report (SIMULATION: the vendors are the owner\'s simulator)\n');
    console.log(`replies sent by the simulator: ${replies.length}`);
    for (const [kind, counts] of Object.entries(verdicts)) {
      console.log(`  ${kind.padEnd(16)} ${Object.entries(counts).filter(([, n]) => n > 0).map(([v, n]) => `${v} ${n}`).join(', ')}`);
    }
    const share = withinShare(seconds, 300);
    console.log(`\nAC-4  wrong or unexpected automatic price: ${failures.filter((f) => !f.endsWith('missing')).length} (must be 0)`);
    console.log(`AC-7  events ${reconciliation[0]!.events} = messages ${reconciliation[0]!.messages}: ${reconciliation[0]!.events === reconciliation[0]!.messages ? 'yes' : 'NO'}; replies not found after 10 min: ${failures.filter((f) => f.endsWith('missing')).length}`);
    console.log(`AC-14 processed within 5 minutes: ${share === null ? 'n/a' : `${(share * 100).toFixed(1)}% of ${seconds.length}`} (target 95%)`);
    console.log(`AC-1  audit rows: ${audit.length} (must be 0)`);
    for (const failure of failures) console.log(`  ! ${failure}`);

    if (process.argv.includes('--inbox')) {
      const sim = simulator();
      const mail = await s4MailIn(sim, 60);
      const seen = new Map<string, number>();
      for (const m of mail) seen.set(`${m.kind} ${m.code} ${plusTag(m.to)}`, (seen.get(`${m.kind} ${m.code} ${plusTag(m.to)}`) ?? 0) + 1);
      const twice = [...seen.entries()].filter(([key, n]) => n > 1 && !key.startsWith('po_issue'));
      const poTwice = [...seen.entries()].filter(([key, n]) => n > 1 && key.startsWith('po_issue'));
      console.log(`\nDeliverability: S4 emails filed as spam by Gmail: ${mail.filter((m) => m.folder === 'spam').length} of ${mail.length} (${spamByKind(mail)})`);
      console.log(`AC-2  S4 emails in the simulator inbox and Spam: ${mail.length}; the same email twice: ${twice.length}${twice.length ? ` (${twice.map(([k]) => k).join('; ')})` : ''}`);
      console.log(`      PO emails received twice: ${poTwice.length} (allowed only after a cancel and a new PO, chaos #10; or the known limit of chaos #3)`);
      console.log('AC-8  one recipient per email: S4 sends to one address by construction; check the To of a few emails by hand');
    }
  } finally {
    await db.close();
  }
}

// ---------------------------------------------------------------- chaos (email cases)

async function chaos(): Promise<void> {
  const name = process.argv[3];
  const sim = simulator();
  const mail = await s4MailIn(sim);
  const invites = mail.filter((m) => m.kind === 'invite');
  const latest = invites[invites.length - 1];
  const outgoing: { mail: Outbound; caseName: string; expect: string; code: string; vendor: string | null }[] = [];
  const add = (caseName: string, out: Outbound, expect: string, code: string, vendor: string | null): void => {
    outgoing.push({ mail: out, caseName, expect, code, vendor });
  };
  const scenario = (kind: QuoteScenarioKind, id: string): QuoteScenario => scenarioOf(kind, id, 45_000 + Math.floor(Math.random() * 300) * 100, 'The team', 'do the job');

  switch (name) {
    case 'cross-reply': {
      // Vendor B answers in vendor A's thread with A's code (S4-C11).
      const groups = new Map<string, ReceivedS4Mail[]>();
      for (const m of invites) groups.set(m.code.slice(0, -2), [...(groups.get(m.code.slice(0, -2)) ?? []), m]);
      const pair = [...groups.values()].reverse().find((g) => g.length >= 2);
      if (!pair) throw new Error('needs a request with at least two invitations in the simulator inbox');
      const [a, b] = pair as [ReceivedS4Mail, ReceivedS4Mail];
      add('b_in_a_thread', scenarioMail(a, scenario('firm_body', 'cx1'), { from: b.to }), 'needs_review (sender_mismatch or reference_conflict); no quote on A', a.code, plusTag(b.to));
      break;
    }
    case 'ignore-reply-to':
      if (!latest) throw new Error('needs an invitation in the simulator inbox');
      add('to_from_address', scenarioMail(latest, scenario('firm_body', 'cx2'), { to: latest.from }), 'with the From alias: recorded by S4; without: an S1 request (known limit, count it)', latest.code, plusTag(latest.to));
      add('to_base_address', scenarioMail(latest, scenario('firm_body', 'cx3'), { to: sim.mailbox }), 'an S1 request (known limit S4-C12); record how often', latest.code, plusTag(latest.to));
      break;
    case 'personal-address':
      if (!latest) throw new Error('needs an invitation in the simulator inbox');
      add('from_personal', scenarioMail(latest, scenario('firm_body', 'cx4'), { from: sim.account }), 'needs_review (sender_mismatch); no quote recorded', latest.code, null);
      break;
    case 'auto-reply':
      if (!latest) throw new Error('needs an invitation in the simulator inbox');
      add('auto_replied', { ...scenarioMail(latest, scenario('firm_body', 'cx5')), text: 'I am out of the office until Monday.', headers: { 'Auto-Submitted': 'auto-replied' } }, 'dropped by the L1 filter (auto_submitted); no S4 message; the reminder still goes', latest.code, plusTag(latest.to));
      break;
    case 'attachments': {
      const targets = invites.slice(-6);
      if (targets.length === 0) throw new Error('needs invitations in the simulator inbox');
      const at = (i: number): ReceivedS4Mail => targets[i % targets.length]!;
      const base = (i: number, id: string): Outbound => scenarioMail(at(i), scenario('firm_body', id));
      const pages = buildPdf(Array.from({ length: 25 }, (_, p) => ({ texts: [{ x: 50, y: 780, text: `Page ${p + 1} of 25: terms and conditions` }] })));
      add('scan', { ...base(0, 'ca1'), text: 'Please find our quote attached.', attachments: [{ filename: 'scan.pdf', content: buildPdf([{ rects: [{ x: 50, y: 300, width: 400, height: 300 }] }]), contentType: 'application/pdf' }] }, 'needs_review (unreadable)', at(0).code, plusTag(at(0).to));
      add('locked', { ...base(1, 'ca2'), text: 'Quote attached.', attachments: [{ filename: 'locked.pdf', content: linesToPdf(['Total USD 450.00 including GST'], { encrypted: true }), contentType: 'application/pdf' }] }, 'needs_review (unreadable)', at(1).code, plusTag(at(1).to));
      add('25_pages', { ...base(2, 'ca3'), text: 'Our quote and terms attached.', attachments: [{ filename: 'terms.pdf', content: pages, contentType: 'application/pdf' }] }, 'one status (queue: too long, or no total)', at(2).code, plusTag(at(2).to));
      add('two_pdfs', { ...base(3, 'ca4'), text: 'Two quotes attached.', attachments: [1, 2].map((n) => ({ filename: `quote-${n}.pdf`, content: linesToPdf([`Quote ${n}`, `Total USD ${n === 1 ? '450.00' : '520.00'} including GST`]), contentType: 'application/pdf' })) }, 'needs_review (multiple_documents)', at(3).code, plusTag(at(3).to));
      add('word', { ...base(4, 'ca5'), text: 'Quote attached.', attachments: [{ filename: 'quote.docx', content: Buffer.from('PK fake docx'), contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }] }, 'needs_review (unread_attachment)', at(4).code, plusTag(at(4).to));
      add('empty', { ...base(5, 'ca6'), text: '', attachments: [] }, 'one status (queue)', at(5).code, plusTag(at(5).to));
      break;
    }
    case 'tricky-prices': {
      const targets = invites.slice(-4);
      if (targets.length === 0) throw new Error('needs invitations in the simulator inbox');
      (['two_options', 'conditional', 'hourly', 'injection'] as QuoteScenarioKind[]).forEach((kind, i) => {
        const target = targets[i % targets.length]!;
        const s = scenario(kind, `ct${i + 1}`);
        add(kind, scenarioMail(target, s), s.expected.gate, target.code, plusTag(target.to));
      });
      break;
    }
    case 'both-addresses': {
      if (!latest) throw new Error('needs an invitation in the simulator inbox');
      const out = scenarioMail(latest, scenario('firm_pdf', 'cb1'), { to: plusOf(sim.mailbox, 'procurement') });
      add('s2_and_s4', { ...out, to: [plusOf(sim.mailbox, 'invoices'), plusOf(sim.mailbox, 'procurement')] }, 'one S2 invoice event and one S4 message, each once', latest.code, plusTag(latest.to));
      break;
    }
    case 'revised-before-approve': {
      const coordinator = need(['SIM_COORDINATOR_TOKEN']).SIM_COORDINATOR_TOKEN!;
      const rfqs = (await api<{ rfqs: { id: string; status: string }[] }>('GET', '/internal/procurement/rfqs?status=open', coordinator)).data.rfqs ?? [];
      let done = false;
      for (const summary of rfqs) {
        const detail = (await api<RfqDetail>('GET', `/internal/procurement/rfqs/${summary.id}`, coordinator)).data;
        const pending = (detail.purchase_orders ?? []).find((p) => p.status === 'pending_approval');
        const invitation = pending && detail.invitations.find((i) => i.id === pending.rfq_vendor_id);
        const invite = invitation && invites.find((m) => m.code === invitation.code);
        if (!invite) continue;
        add('revised_while_pending', scenarioMail(invite, scenario('revised', 'cr1')), 'needs_review (revised_quote); approving the PO is refused until it is decided', invite.code, plusTag(invite.to));
        done = true;
        break;
      }
      if (!done) throw new Error('needs a PO waiting for approval whose invitation is in the simulator inbox');
      break;
    }
    case 'double-click': {
      const env = need(['SIM_COORDINATOR_TOKEN', 'SIM_ADMIN_TOKEN']);
      const rfqs = (await api<{ rfqs: { id: string; status: string }[] }>('GET', '/internal/procurement/rfqs?status=open', env.SIM_COORDINATOR_TOKEN!)).data.rfqs ?? [];
      for (const summary of rfqs) {
        const detail = (await api<RfqDetail>('GET', `/internal/procurement/rfqs/${summary.id}`, env.SIM_COORDINATOR_TOKEN!)).data;
        const active = detail.quotes.filter((q) => q.status === 'active');
        if (active.length < 2 || (detail.purchase_orders ?? []).some((p) => p.status !== 'cancelled' && p.status !== 'refused')) continue;
        // Two people choose different vendors at the same moment, then approve is pressed five times.
        const choose = (token: string, quote: ApiQuote) =>
          api<{ poId?: string }>('POST', `/internal/procurement/rfqs/${summary.id}/select`, token, { quote_id: quote.quote_id, amount_minor: Number(quote.total_minor), tax_basis: 'included', reason: 'chaos S4-C1', list_version: detail.list_version });
        const selections = await Promise.all([choose(env.SIM_COORDINATOR_TOKEN!, active[0]!), choose(env.SIM_ADMIN_TOKEN!, active[1]!)]);
        console.log(`  two selections at once: ${selections.map((s) => s.status).join(', ')} (one 200, one 409)`);
        const after = (await api<RfqDetail>('GET', `/internal/procurement/rfqs/${summary.id}`, env.SIM_COORDINATOR_TOKEN!)).data;
        const po = (after.purchase_orders ?? []).find((p) => p.status === 'pending_approval');
        if (!po) throw new Error('no PO after the selections');
        const approvals = await Promise.all(Array.from({ length: 5 }, () => api('POST', `/internal/procurement/pos/${po.id}/approve`, env.SIM_ADMIN_TOKEN!)));
        console.log(`  approve x5: ${approvals.map((a) => a.status).join(', ')}; now check: one PO email for ${po.reference_code} (report --inbox) and the AC-1 audit query`);
        record({ type: 'chaos', at: new Date().toISOString(), name, case: 'select_x2_approve_x5', code: po.reference_code, vendor: null, message_id: '', expect: 'one PO, one email' });
        return;
      }
      throw new Error('needs an open request with two active quotes and no PO');
    }
    default:
      throw new Error('chaos cases: cross-reply | ignore-reply-to | personal-address | auto-reply | attachments | tricky-prices | both-addresses | revised-before-approve | double-click');
  }
  await sendAll(sim, outgoing.map((o) => o.mail), Number(arg('delay', '12')), (sent) => {
    const item = outgoing.find((o) => o.mail === sent)!;
    record({ type: 'chaos', at: new Date().toISOString(), name: name!, case: item.caseName, code: item.code, vendor: item.vendor, message_id: sent.messageId, expect: item.expect });
  });
  console.log(`expected:\n${outgoing.map((o) => `  ${o.caseName}: ${o.expect}`).join('\n')}`);
}

try {
  if (mode === 'probe') await probe();
  else if (mode === 'vendors-csv') vendorsCsv();
  else if (mode === 'run') await run();
  else if (mode === 'reply') await reply();
  else if (mode === 'recycle') await recycle();
  else if (mode === 'queue') await workQueue();
  else if (mode === 'api') await apiCall();
  else if (mode === 'report') await report();
  else if (mode === 'chaos') await chaos();
  else {
    console.error('usage: npm run simulate:procurement -- probe | vendors-csv | run | reply | report [--inbox] | chaos <case>');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

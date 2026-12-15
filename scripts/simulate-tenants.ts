/**
 * Simulated tenants for the laptop pilot (ADR-0009).
 *
 *   npm run simulate -- send   [--count 6] [--seed 123] [--delay 20]
 *   npm run simulate -- reply
 *   npm run simulate -- report
 *
 * send    writes realistic maintenance emails (src/dev/tenant-scenarios.ts)
 *         from the tenant test account to the system mailbox, a few seconds
 *         apart, and records each one with what we expect in
 *         logs/simulation.jsonl.
 * reply   answers the system's "A few details we still need" emails in the
 *         tenant mailbox with a location, sometimes misspelt, like a tenant.
 * report  compares what was expected with what the system did, per scenario
 *         kind, and counts the requests towards the pilot's 100.
 *
 * The tenant account is a second test mailbox, never a client's:
 *   SIM_TENANT_EMAIL, SIM_TENANT_PASSWORD (app password) in .env.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { loadConfig } from '../src/platform/config.ts';
import { createDb, type Db } from '../src/platform/state/db.ts';
import { generateScenarios, misspell, type Building, type Scenario } from '../src/dev/tenant-scenarios.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const root = path.resolve(import.meta.dirname, '..');
const LOG = path.join(root, 'logs', 'simulation.jsonl');
const mode = process.argv[2];
function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type SentEntry = Scenario & { type: 'sent'; sent_at: string; seed: number; index: number; message_id: string };
type ReplyEntry = { type: 'reply'; sent_at: string; in_reply_to: string; reference: string; text: string };

function record(entry: SentEntry | ReplyEntry): void {
  mkdirSync(path.dirname(LOG), { recursive: true });
  appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
}

function tenantAccount(): { email: string; password: string } {
  const email = process.env.SIM_TENANT_EMAIL?.trim();
  const password = process.env.SIM_TENANT_PASSWORD?.trim();
  if (!email || !password) {
    console.error('set SIM_TENANT_EMAIL and SIM_TENANT_PASSWORD (the tenant test account) in .env');
    process.exit(2);
  }
  return { email, password };
}

async function loadBuildings(db: Db, tenantId: string): Promise<Building[]> {
  const rows = await db.query<{ label: string; unit_reference: string | null }>(
    'SELECT label, unit_reference FROM s1_properties WHERE tenant_id = $1 AND is_active = true ORDER BY label, unit_reference',
    [tenantId],
  );
  const byLabel = new Map<string, string[]>();
  for (const row of rows) {
    const units = byLabel.get(row.label) ?? [];
    if (row.unit_reference) units.push(row.unit_reference);
    byLabel.set(row.label, units);
  }
  return [...byLabel].map(([label, units]) => ({ label, units }));
}

function smtp(account: { email: string; password: string }): Transporter {
  return nodemailer.createTransport({
    host: process.env.SIM_SMTP_HOST ?? 'smtp.gmail.com',
    port: Number(process.env.SIM_SMTP_PORT ?? 587),
    secure: false,
    auth: { user: account.email, pass: account.password },
  });
}

async function send(): Promise<void> {
  const config = loadConfig();
  const account = tenantAccount();
  const target = config.mail.imap?.user ?? config.mail.selfAddresses[0];
  if (!target) throw new Error('no system mailbox: set IMAP_USER or SELF_ADDRESSES');
  if (target.toLowerCase() === account.email.toLowerCase()) throw new Error('the tenant account must differ from the system mailbox');

  const db = createDb(config.databaseUrl);
  const buildings = await loadBuildings(db, config.tenantId);
  await db.close();

  const count = Number(arg('count', '6'));
  const seed = Number(arg('seed', String(Date.now() % 1_000_000_000)));
  const delaySeconds = Number(arg('delay', '20'));
  const scenarios = generateScenarios({ seed, count, buildings });
  const transport = smtp(account);

  console.log(`sending ${count} email(s) to ${target} (seed ${seed}, ${delaySeconds}s apart)`);
  for (const [index, scenario] of scenarios.entries()) {
    const messageId = `<sim-${seed}-${index}@operator-platform.test>`;
    await transport.sendMail({
      from: { name: scenario.reporter, address: account.email },
      to: target,
      subject: scenario.subject,
      text: scenario.text,
      messageId,
    });
    record({ type: 'sent', sent_at: new Date().toISOString(), seed, index, message_id: messageId, ...scenario });
    console.log(`  ${index + 1}/${count} ${scenario.kind.padEnd(13)} ${scenario.language} "${scenario.subject}" -> expect ${scenario.expect.path}`);
    if (index < scenarios.length - 1) await sleep(delaySeconds * 1_000);
  }
  transport.close();
  console.log(`recorded in ${path.relative(root, LOG)}`);
}

async function reply(): Promise<void> {
  const config = loadConfig();
  const account = tenantAccount();
  const system = (config.mail.smtp?.from ?? config.mail.imap?.user ?? '').toLowerCase();
  const db = createDb(config.databaseUrl);
  const buildings = await loadBuildings(db, config.tenantId);
  await db.close();

  const client = new ImapFlow({
    host: process.env.SIM_IMAP_HOST ?? 'imap.gmail.com',
    port: Number(process.env.SIM_IMAP_PORT ?? 993),
    secure: true,
    auth: { user: account.email, pass: account.password },
    logger: false,
  });
  const transport = smtp(account);
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  let answered = 0;
  try {
    const uids = (await client.search({ seen: false, from: system }, { uid: true })) || [];
    for (const uid of uids) {
      const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!message || !message.source) continue;
      const parsed = await simpleParser(message.source);
      if (!/A few details we still need/i.test(parsed.subject ?? '')) continue;

      const building = buildings[Math.floor(Math.random() * buildings.length)]!;
      const unit = building.units[Math.floor(Math.random() * building.units.length)]!;
      const name = Math.random() < 0.3 ? misspell(building.label, Math.random()) : building.label;
      const text = Math.random() < 0.4 ? `Di ${name}, unit ${unit}.` : `It is ${name}, unit ${unit}.`;
      await transport.sendMail({
        from: account.email,
        to: system,
        subject: `Re: ${parsed.subject}`,
        text: `${text}\n\nOn ${parsed.date?.toUTCString()}, ${system} wrote:\n> ${(parsed.text ?? '').split('\n').join('\n> ')}`,
        inReplyTo: parsed.messageId,
        references: [parsed.messageId ?? ''].filter(Boolean),
      });
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      const reference = /\[(MR-[\d-]+)\]/.exec(parsed.subject ?? '')?.[1] ?? '?';
      record({ type: 'reply', sent_at: new Date().toISOString(), in_reply_to: parsed.messageId ?? '', reference, text });
      console.log(`  replied to ${reference}: "${text}"`);
      answered += 1;
    }
  } finally {
    lock.release();
    await client.logout();
    transport.close();
  }
  console.log(answered === 0 ? 'no "A few details we still need" emails waiting' : `${answered} reply(ies) sent`);
}

type Outcome = { status: string; issue_category: string | null; urgency: string | null; hitl: boolean; needs_info: boolean };

async function report(): Promise<void> {
  if (!existsSync(LOG)) {
    console.log('nothing sent yet: run "npm run simulate -- send" first');
    return;
  }
  const sent = readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as SentEntry | ReplyEntry)
    .filter((entry): entry is SentEntry => entry.type === 'sent');
  const config = loadConfig();
  const db = createDb(config.databaseUrl);

  const outcomes = new Map<string, Outcome>();
  for (const entry of sent) {
    const id = entry.message_id.replace(/[<>]/g, '').toLowerCase();
    const rows = await db.query<Outcome>(
      `SELECT r.status, r.issue_category, r.urgency,
              EXISTS (SELECT 1 FROM hitl_tasks h JOIN s1_run_requests rr ON rr.run_id = h.run_id
                       WHERE rr.request_id = r.id) AS hitl,
              EXISTS (SELECT 1 FROM s1_request_events ev WHERE ev.request_id = r.id AND ev.reason = 'gate:needs_info') AS needs_info
         FROM events e JOIN s1_requests r ON r.event_id = e.id
        WHERE e.tenant_id = $1 AND lower(e.payload->>'message_id') = $2`,
      [config.tenantId, id],
    );
    if (rows[0]) outcomes.set(entry.message_id, rows[0]);
  }
  const total = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM s1_requests WHERE tenant_id = $1', [config.tenantId]);
  await db.close();

  const pathOf = (o: Outcome): string => (o.hitl ? 'hitl' : o.needs_info ? 'needs_info' : 'auto');
  const kinds = [...new Set(sent.map((s) => s.kind))];
  console.log(`Simulation report (${sent.length} sent, ${outcomes.size} processed)\n`);
  console.log(`${'kind'.padEnd(14)}${'sent'.padStart(5)}${'done'.padStart(6)}${'path ok'.padStart(9)}${'cat ok'.padStart(8)}${'urg ok'.padStart(8)}`);
  const mismatches: string[] = [];
  for (const kind of kinds) {
    const group = sent.filter((s) => s.kind === kind);
    const done = group.filter((s) => outcomes.has(s.message_id));
    let pathOk = 0; let catOk = 0; let catChecked = 0; let urgOk = 0;
    for (const s of done) {
      const o = outcomes.get(s.message_id)!;
      if (pathOf(o) === s.expect.path) pathOk += 1;
      if (s.expect.category) { catChecked += 1; if (o.issue_category === s.expect.category) catOk += 1; }
      if (o.urgency === s.expect.urgency) urgOk += 1;
      const wrong = [
        pathOf(o) !== s.expect.path ? `path ${pathOf(o)} (expected ${s.expect.path})` : '',
        s.expect.category && o.issue_category !== s.expect.category ? `category ${o.issue_category} (expected ${s.expect.category})` : '',
        o.urgency !== s.expect.urgency ? `urgency ${o.urgency} (expected ${s.expect.urgency})` : '',
      ].filter(Boolean);
      if (wrong.length > 0) mismatches.push(`${kind} "${s.subject}" [${s.language}]: ${wrong.join('; ')}${s.expect.note ? ` | note: ${s.expect.note}` : ''}`);
    }
    console.log(`${kind.padEnd(14)}${String(group.length).padStart(5)}${String(done.length).padStart(6)}${`${pathOk}/${done.length}`.padStart(9)}${`${catOk}/${catChecked}`.padStart(8)}${`${urgOk}/${done.length}`.padStart(8)}`);
  }
  const waiting = sent.filter((s) => !outcomes.has(s.message_id)).length;
  console.log(`\nnot processed yet: ${waiting}`);
  console.log(`pilot volume: ${total[0]!.count} request(s) in total for ${config.tenantId} (target 100, ADR-0009)`);
  if (mismatches.length > 0) {
    console.log('\nDisagreements (decide per line: is the system or the expectation wrong?)');
    for (const line of mismatches) console.log(`  - ${line}`);
  }
}

if (mode === 'send') await send();
else if (mode === 'reply') await reply();
else if (mode === 'report') await report();
else {
  console.error('usage: npm run simulate -- send [--count 6] [--seed 123] [--delay 20] | reply | report');
  process.exit(2);
}

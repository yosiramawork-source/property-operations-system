/**
 * Simulated vendors for the S2 laptop phase (ADR-0009, plan task 9).
 *
 *   npm run simulate:vendors -- prepare [--close 20] [--open 3]
 *   npm run simulate:vendors -- send    [--count 10] [--seed 123] [--delay 12]
 *   npm run simulate:vendors -- report
 *
 * prepare  plays the coordinator in S1: assigns test work orders to vendors of
 *          the vendor master and closes them (and leaves a few assigned but
 *          open), through S1's own actions, like a person on /ui would. This
 *          is the only place S2 testing touches S1 data (S2 rules §4.2).
 * send     writes invoices (src/dev/vendor-scenarios.ts) as PDFs, or in the
 *          body, and sends them from the simulator test account to S2's
 *          address, a few seconds apart; each is recorded with what S2
 *          should do in logs/vendor-simulation.jsonl.
 * report   compares what was expected with what S2 did, per scenario kind.
 *
 * Gmail limits (ADR-0009 item 4) are shared with S1: at most about 30 emails
 * per wave, 10 seconds apart, about 100 a day in total.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { loadConfig } from '../src/platform/config.ts';
import type { AuthContext } from '../src/platform/http/auth.ts';
import { createDb } from '../src/platform/state/db.ts';
import { renderInvoice } from '../src/dev/invoice-render.ts';
import { buildPdf, linesToPdf } from '../src/dev/pdf-writer.ts';
import { generateVendorScenarios, type VendorScenario } from '../src/dev/vendor-scenarios.ts';
import { assignRequest, closeRequest } from '../src/systems/s1-maintenance/http/actions.ts';
import { loadS2Config } from '../src/systems/s2-invoices/domain/config.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const root = path.resolve(import.meta.dirname, '..');
const LOG = path.join(root, 'logs', 'vendor-simulation.jsonl');
const mode = process.argv[2];
function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type SentEntry = {
  type: 'sent';
  sent_at: string;
  seed: number;
  index: number;
  message_id: string;
  kind: string;
  invoice_number: string | null;
  reference: string | null;
  expect: VendorScenario['expect'];
};
type PreparedEntry = { type: 'prepared'; at: string; reference: string; assignee: string; closed: boolean };

function record(entry: SentEntry | PreparedEntry): void {
  mkdirSync(path.dirname(LOG), { recursive: true });
  appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
}

function readLog(): (SentEntry | PreparedEntry)[] {
  if (!existsSync(LOG)) return [];
  return readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as SentEntry | PreparedEntry);
}

const config = loadConfig();
const db = createDb(config.databaseUrl);
const tenantId = config.tenantId;
const coordinator: AuthContext = { tokenId: 'simulator', actorId: 'simulator:coordinator', role: 'coordinator', tenantId };

async function vendors(): Promise<{ name: string; aliases: string[] }[]> {
  const rows = await db.query<{ name: string; aliases: string[] }>(
    'SELECT name, aliases FROM s2_vendors WHERE tenant_id = $1 AND is_active ORDER BY name',
    [tenantId],
  );
  if (rows.length === 0) throw new Error('the vendor master is empty: npm run vendors -- fixtures/vendors-example.csv --apply --actor "<you>"');
  return rows;
}

async function prepare(): Promise<void> {
  const close = Number(arg('close', '20'));
  const keepOpen = Number(arg('open', '3'));
  const master = await vendors();
  const candidates = await db.query<{ id: string; reference_code: string }>(
    `SELECT r.id, r.reference_code FROM s1_requests r JOIN s1_work_orders w ON w.request_id = r.id AND w.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1 AND r.status IN ('triage_ready','awaiting_assignment') AND w.status = 'created'
      ORDER BY r.opened_at LIMIT $2`,
    [tenantId, close + keepOpen],
  );
  if (candidates.length === 0) {
    console.log('no work order is waiting for assignment; send some S1 requests first (npm run simulate -- send)');
    return;
  }
  const deps = { db, config };
  let closed = 0;
  let opened = 0;
  for (const [index, request] of candidates.entries()) {
    const vendor = master[index % master.length]!;
    // Coordinators type a short name, as in real life; the vendor master knows it as an alias.
    const assignee = vendor.aliases[0] ?? vendor.name;
    const assigned = await assignRequest(deps, coordinator, request.id, { assigneeType: 'vendor', assigneeRef: assignee });
    if (!assigned.ok) {
      console.log(`  ${request.reference_code}: not assigned (${assigned.message})`);
      continue;
    }
    const shouldClose = closed < close;
    if (shouldClose) {
      const done = await closeRequest(deps, coordinator, request.id, { completionNote: `Completed by ${assignee} (simulated).` });
      if (!done.ok) {
        console.log(`  ${request.reference_code}: not closed (${done.message})`);
        continue;
      }
      closed += 1;
    } else {
      opened += 1;
    }
    record({ type: 'prepared', at: new Date().toISOString(), reference: request.reference_code, assignee, closed: shouldClose });
    console.log(`  ${request.reference_code} -> ${assignee}${shouldClose ? ', closed' : ', left open'}`);
  }
  console.log(`prepared: ${closed} closed, ${opened} left open`);
}

async function send(): Promise<void> {
  const account = { email: process.env.SIM_TENANT_EMAIL?.trim(), password: process.env.SIM_TENANT_PASSWORD?.trim() };
  if (!account.email || !account.password) throw new Error('set SIM_TENANT_EMAIL and SIM_TENANT_PASSWORD (the simulator test account) in .env');
  const s2 = await loadS2Config(db, tenantId);
  const target = s2.inboundAddresses[0]!;
  const count = Number(arg('count', '10'));
  const seed = Number(arg('seed', String(Date.now() % 1_000_000_000)));
  const delaySeconds = Math.max(10, Number(arg('delay', '12')));
  if (count > 30) throw new Error('at most 30 emails per wave (ADR-0009 item 4)');

  const log = readLog();
  const invoiced = new Set(log.filter((e): e is SentEntry => e.type === 'sent' && e.reference !== null).map((e) => e.reference!));
  const usedNumbers = new Set(log.filter((e): e is SentEntry => e.type === 'sent' && e.invoice_number !== null).map((e) => e.invoice_number!));
  const workOrders = await db.query<{ reference_code: string; assignee_ref: string | null; work_order_status: string }>(
    `SELECT reference_code, assignee_ref, work_order_status FROM s1_work_order_lookup_v1 l
      WHERE l.tenant_id = $1 AND l.assignee_type = 'vendor' AND l.work_order_status IN ('completed','assigned')
        AND NOT EXISTS (SELECT 1 FROM s2_invoice_matches m WHERE m.tenant_id = l.tenant_id AND m.work_order_id = l.work_order_id AND m.status = 'active')
      ORDER BY l.work_order_completed_at NULLS LAST, l.reference_code`,
    [tenantId],
  );
  const fresh = workOrders.filter((wo) => !invoiced.has(wo.reference_code));
  const scenarios = generateVendorScenarios({
    seed,
    count,
    vendors: await vendors(),
    completed: fresh.filter((wo) => wo.work_order_status === 'completed').map((wo) => ({ reference: wo.reference_code, assignee: wo.assignee_ref, completed: true })),
    open: fresh.filter((wo) => wo.work_order_status === 'assigned').map((wo) => ({ reference: wo.reference_code, assignee: wo.assignee_ref, completed: false })),
    usedNumbers,
    today: new Date(),
  });

  const transport = nodemailer.createTransport({
    host: process.env.SIM_SMTP_HOST ?? 'smtp.gmail.com',
    port: Number(process.env.SIM_SMTP_PORT ?? 587),
    secure: false,
    auth: { user: account.email, pass: account.password },
  });
  console.log(`sending ${scenarios.length} invoice email(s) to S2 (seed ${seed}, ${delaySeconds}s apart)`);
  const pdfs: (Buffer | null)[] = [];
  for (const [index, scenario] of scenarios.entries()) {
    const rendered = scenario.spec ? renderInvoice(scenario.spec) : null;
    const pdf =
      scenario.resendOf !== undefined
        ? pdfs[scenario.resendOf] ?? null
        : scenario.spec === null
          ? // A different picture each time: two scans are two files (an identical scan is, rightly, a duplicate).
            buildPdf([{ rects: [{ x: 60, y: 200, width: 470, height: 560, gray: 0.85 }, { x: 40 + (index % 7) * 10, y: 60 + (seed % 97), width: 120 + (index % 13), height: 18, gray: 0.3 }] }])
          : rendered!.pdf;
    pdfs.push(pdf);
    const body = scenario.spec?.layout === 'body' && rendered ? rendered.text : scenario.body;
    const messageId = `<vendor-sim-${seed}-${index}@operator-platform.test>`;
    await transport.sendMail({
      from: { name: scenario.spec?.vendor ?? 'Vendor accounts', address: account.email },
      to: target,
      subject: scenario.subject,
      text: body,
      messageId,
      attachments: pdf ? [{ filename: `${scenario.spec?.number ?? 'scan'}.pdf`, content: pdf, contentType: 'application/pdf' }] : [],
    });
    record({
      type: 'sent',
      sent_at: new Date().toISOString(),
      seed,
      index,
      message_id: messageId,
      kind: scenario.kind,
      invoice_number: scenario.spec?.number ?? null,
      reference: scenario.reference,
      expect: scenario.expect,
    });
    console.log(`  ${index + 1}/${scenarios.length} ${scenario.kind.padEnd(16)} ${scenario.spec?.number ?? '(scan)'} -> expect ${scenario.expect.status}${scenario.expect.reasons ? `:${scenario.expect.reasons.join('+')}` : ''}`);
    if (index < scenarios.length - 1) await sleep(delaySeconds * 1_000);
  }
  transport.close();
  console.log(`recorded in ${path.relative(root, LOG)}`);
}

/**
 * Chaos experiments of the S2 runbook §5 that are made of emails:
 *   pdfs           one email with a 12 MB PDF, a locked PDF, a broken PDF and a 25-page PDF (S2-C6)
 *   both-addresses one invoice sent to the S1 address and the S2 address at once (S2-C7)
 *   resend         the same email (same Message-ID) sent twice (S2-C8)
 *   same-wo        two different invoices for one work order in one go (S2-C9)
 */
async function chaos(): Promise<void> {
  const which = process.argv[3];
  const account = { email: process.env.SIM_TENANT_EMAIL?.trim(), password: process.env.SIM_TENANT_PASSWORD?.trim() };
  if (!account.email || !account.password) throw new Error('set SIM_TENANT_EMAIL and SIM_TENANT_PASSWORD in .env');
  const s2 = await loadS2Config(db, tenantId);
  const s1Rows = await db.query<{ addresses: string[] }>(
    `SELECT config->'inbound_addresses' AS addresses FROM tenant_systems WHERE tenant_id = $1 AND system_key = 's1-maintenance'`,
    [tenantId],
  );
  const transport = nodemailer.createTransport({
    host: process.env.SIM_SMTP_HOST ?? 'smtp.gmail.com',
    port: Number(process.env.SIM_SMTP_PORT ?? 587),
    secure: false,
    auth: { user: account.email, pass: account.password },
  });
  const stamp = Date.now();
  const master = await vendors();
  const fresh = await db.query<{ reference_code: string; assignee_ref: string }>(
    `SELECT reference_code, assignee_ref FROM s1_work_order_lookup_v1 l
      WHERE l.tenant_id = $1 AND l.work_order_status = 'completed' AND l.assignee_type = 'vendor'
        AND NOT EXISTS (SELECT 1 FROM s2_invoice_matches m WHERE m.tenant_id = l.tenant_id AND m.work_order_id = l.work_order_id)
      ORDER BY l.work_order_completed_at DESC LIMIT 5`,
    [tenantId],
  );
  const vendorOf = (assignee: string): string =>
    master.find((v) => [v.name, ...v.aliases].some((n) => n.toLowerCase() === assignee.toLowerCase()))?.name ?? master[0]!.name;
  const invoiceFor = (reference: string, assignee: string, number: string, amount = '180.00', tax = '18.00', total = '198.00') =>
    renderInvoice({
      vendor: vendorOf(assignee),
      number,
      date: new Date().toISOString().slice(0, 10),
      referenceLine: `Work order: ${reference}`,
      lines: [{ description: 'Chaos test job', quantity: '1', unitPrice: amount, amount }],
      subtotal: amount,
      tax,
      total,
    });
  const sendOne = async (input: { to: string[]; subject: string; text: string; messageId: string; attachments: { filename: string; content: Buffer }[] }) => {
    await transport.sendMail({
      from: { name: 'Vendor chaos test', address: account.email! },
      to: input.to,
      subject: input.subject,
      text: input.text,
      messageId: input.messageId,
      attachments: input.attachments.map((a) => ({ ...a, contentType: 'application/pdf' })),
    });
    record({ type: 'sent', sent_at: new Date().toISOString(), seed: stamp, index: 0, message_id: input.messageId, kind: `chaos:${which}`, invoice_number: null, reference: null, expect: { status: 'needs_review' } });
  };

  if (which === 'pdfs') {
    const big = Buffer.concat([linesToPdfFor(['INVOICE large']), Buffer.alloc(12 * 1024 * 1024, 32)]);
    const locked = linesToPdfFor(['INVOICE locked', 'Total due: $10.00'], true);
    const broken = Buffer.from('%PDF-1.4 this file was cut off');
    const long = linesToPdfFor(Array.from({ length: 25 * 60 }, (_, i) => `Line ${i + 1} of a very long statement`));
    await sendOne({
      to: [s2.inboundAddresses[0]!],
      subject: 'Chaos S2-C6: four bad PDFs',
      text: 'Four attachments that cannot be read.',
      messageId: `<vendor-chaos-pdfs-${stamp}@operator-platform.test>`,
      attachments: [
        { filename: 'large.pdf', content: big },
        { filename: 'locked.pdf', content: locked },
        { filename: 'broken.pdf', content: broken },
        { filename: 'long.pdf', content: long },
      ],
    });
  } else if (which === 'both-addresses') {
    const wo = fresh[0];
    if (!wo) throw new Error('no completed work order without an invoice');
    const rendered = invoiceFor(wo.reference_code, wo.assignee_ref, `CHAOS-${stamp % 100000}`);
    await sendOne({
      to: [s2.inboundAddresses[0]!, ...((s1Rows[0]?.addresses ?? []).slice(0, 1))],
      subject: `Invoice for ${wo.reference_code} (also to maintenance)`,
      text: 'Invoice attached; copying the maintenance team.',
      messageId: `<vendor-chaos-both-${stamp}@operator-platform.test>`,
      attachments: [{ filename: 'invoice.pdf', content: rendered.pdf! }],
    });
  } else if (which === 'resend') {
    const wo = fresh[0];
    if (!wo) throw new Error('no completed work order without an invoice');
    const rendered = invoiceFor(wo.reference_code, wo.assignee_ref, `CHAOS-R-${stamp % 100000}`);
    const messageId = `<vendor-chaos-resend-${stamp}@operator-platform.test>`;
    for (let i = 0; i < 2; i += 1) {
      await sendOne({ to: [s2.inboundAddresses[0]!], subject: `Invoice ${wo.reference_code}`, text: 'Attached.', messageId, attachments: [{ filename: 'invoice.pdf', content: rendered.pdf! }] });
      await sleep(10_000);
    }
  } else if (which === 'same-wo') {
    const wo = fresh[0];
    if (!wo) throw new Error('no completed work order without an invoice');
    const first = invoiceFor(wo.reference_code, wo.assignee_ref, `CHAOS-A-${stamp % 100000}`);
    const second = invoiceFor(wo.reference_code, wo.assignee_ref, `CHAOS-B-${stamp % 100000}`, '200.00', '20.00', '220.00');
    await sendOne({
      to: [s2.inboundAddresses[0]!],
      subject: `Two invoices for ${wo.reference_code}`,
      text: 'Both attached.',
      messageId: `<vendor-chaos-samewo-${stamp}@operator-platform.test>`,
      attachments: [
        { filename: 'a.pdf', content: first.pdf! },
        { filename: 'b.pdf', content: second.pdf! },
      ],
    });
  } else {
    throw new Error('chaos: pdfs | both-addresses | resend | same-wo');
  }
  transport.close();
  console.log(`chaos ${which} sent`);
}

function linesToPdfFor(lines: string[], encrypted = false): Buffer {
  return linesToPdf(lines, { encrypted });
}

async function report(): Promise<void> {
  const sent = readLog().filter((e): e is SentEntry => e.type === 'sent');
  const byKind: Record<string, { sent: number; arrived: number; as_expected: number; waiting: number }> = {};
  const misses: Record<string, unknown>[] = [];
  let arrived = 0;
  for (const entry of sent) {
    const id = entry.message_id.replace(/[<>]/g, '').toLowerCase();
    const rows = await db.query<{ status: string; review_reasons: string[]; run_status: string }>(
      `SELECT i.status, i.review_reasons, r.status AS run_status
         FROM events e JOIN s2_invoices i ON i.event_id = e.id AND i.tenant_id = e.tenant_id
         JOIN workflow_runs r ON r.id = i.run_id
        WHERE e.tenant_id = $1 AND e.type = 'invoice.document.received' AND lower(e.payload->>'message_id') = $2`,
      [tenantId, id],
    );
    const bucket = (byKind[entry.kind] ??= { sent: 0, arrived: 0, as_expected: 0, waiting: 0 });
    bucket.sent += 1;
    const invoice = rows[0];
    if (!invoice) continue;
    bucket.arrived += 1;
    arrived += 1;
    if (invoice.status === 'received') {
      bucket.waiting += 1;
      continue;
    }
    const statusOk = invoice.status === entry.expect.status || (entry.expect.status === 'matched' && invoice.status === 'exported');
    const reasonsOk = !entry.expect.reasons || entry.expect.reasons.every((reason) => invoice.review_reasons.includes(reason));
    if (statusOk && reasonsOk) bucket.as_expected += 1;
    else misses.push({ kind: entry.kind, invoice: entry.invoice_number, expected: entry.expect, got: { status: invoice.status, reasons: invoice.review_reasons, run: invoice.run_status } });
  }
  const total = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM s2_invoices WHERE tenant_id = $1', [tenantId]);
  console.log(JSON.stringify({ sent: sent.length, arrived, invoices_in_tenant: Number(total[0]!.count), target: 100, by_kind: byKind, not_as_expected: misses }, null, 2));
}

try {
  if (mode === 'prepare') await prepare();
  else if (mode === 'send') await send();
  else if (mode === 'report') await report();
  else if (mode === 'chaos') await chaos();
  else {
    console.error('usage: npm run simulate:vendors -- prepare [--close 20] [--open 3] | send [--count 10] [--seed n] [--delay 12] | report');
    process.exitCode = 2;
  }
} finally {
  await db.close();
}

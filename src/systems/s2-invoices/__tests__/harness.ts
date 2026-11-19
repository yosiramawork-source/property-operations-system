import { createHash } from 'node:crypto';
import path from 'node:path';
import { loadConfig, type Config } from '../../../platform/config.ts';
import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { routeEmail, type RouteOutcome } from '../../../platform/adapters/email/router.ts';
import { FakeMailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { runOnce } from '../../../platform/orchestration/worker.ts';
import { emailHandlersOf, pipelinesOf } from '../../../platform/system-module.ts';
import { seedTenant, TEST_DATABASE_URL } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';
import { linesToPdf } from '../../../dev/pdf-writer.ts';
import { SYSTEMS } from '../../registry.ts';
import { enableS2 } from '../state/tenant-setup.ts';
import { importVendors } from '../state/vendor-import.ts';

export const S1_ADDRESS = 'maintenance@example.com';
export const S2_ADDRESS = 'maintenance+invoices@example.com';

export const VENDOR_CSV = [
  'name,aliases,emails',
  'Budi Plumbing Services,Budi Plumbing;Budi,billing@budiplumbing.example',
  'Spark Electrical Pty Ltd,Spark Electrical,accounts@spark.example',
  '',
].join('\n');

export function s2TestConfig(tenantId: string, overrides: Record<string, string> = {}): Config {
  return loadConfig({
    DATABASE_URL: TEST_DATABASE_URL,
    TENANT_ID: tenantId,
    INTERNAL_API_TOKEN: 'test-token',
    MAIL_MODE: 'fixture',
    FIXTURE_EMAIL_DIR: path.join(process.cwd(), 'fixtures', 'email'),
    ATTACHMENT_DIR: path.join(process.cwd(), 'tmp', 'attachments-s2'),
    SELF_ADDRESSES: S1_ADDRESS,
    COORDINATOR_EMAILS: 'coordinator@example.com',
    LLM_MODE: 'fake',
    LLM_MODEL: 'fake-model',
    ...overrides,
  });
}

/** A tenant with S1 (maintenance@) and S2 (maintenance+invoices@) switched on and two vendors. */
export async function seedS2(db: Db, tenantId: string, options: { s1Address?: string; s2Address?: string; limitMinor?: number } = {}): Promise<void> {
  await seedTenant(db, { id: tenantId, inboundAddresses: [options.s1Address ?? S1_ADDRESS] });
  await enableS2(db, {
    tenantId,
    inboundAddresses: [options.s2Address ?? S2_ADDRESS],
    ...(options.limitMinor ? { autoMatchLimitMinor: options.limitMinor } : {}),
    actor: 'test',
  });
  const result = await importVendors(db, { tenantId, csv: VENDOR_CSV, apply: true, actor: 'test' });
  if (result.failed.length > 0) throw new Error(`vendor seed failed: ${JSON.stringify(result.failed)}`);
}

let counter = 0;

/** An S1 request with a work order, written straight to S1's tables (test fixture only). */
export async function addWorkOrder(
  db: Db,
  tenantId: string,
  input: {
    reference: string;
    status?: 'created' | 'assigned' | 'in_progress' | 'completed' | 'cancelled';
    assignee?: string | null;
    assigneeType?: 'vendor' | 'technician' | 'internal';
    openedAt?: Date;
    completedAt?: Date;
  },
): Promise<{ requestId: string; workOrderId: string }> {
  counter += 1;
  const requestId = newId('s1req');
  const workOrderId = newId('s1wo');
  const status = input.status ?? 'completed';
  await db.query(
    `INSERT INTO s1_requests (id, tenant_id, channel, reference_code, issue_category, urgency, urgency_source,
                              description_raw, status, opened_at)
     VALUES ($1,$2,'manual',$3,'plumbing','routine','none',$4,$5,$6)`,
    [requestId, tenantId, input.reference, `Leaking tap ${counter}`, status === 'completed' ? 'closed' : 'assigned', input.openedAt ?? new Date('2026-11-01T00:00:00Z')],
  );
  await db.query(
    `INSERT INTO s1_work_orders (id, tenant_id, request_id, status, assignee_type, assignee_ref, completed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      workOrderId,
      tenantId,
      requestId,
      status,
      input.assignee === null ? null : (input.assigneeType ?? 'vendor'),
      input.assignee === undefined ? 'Budi Plumbing' : input.assignee,
      status === 'completed' ? (input.completedAt ?? new Date('2026-11-08T00:00:00Z')) : null,
    ],
  );
  return { requestId, workOrderId };
}

export type InvoiceSpec = {
  vendor?: string;
  number?: string;
  date?: string;
  subtotal?: string;
  tax?: string | null;
  total?: string;
  mr?: string | null;
  lineAmount?: string;
};

const DEFAULTS: Required<Omit<InvoiceSpec, 'tax' | 'mr'>> & { tax: string | null; mr: string | null } = {
  vendor: 'Budi Plumbing Services',
  number: 'INV-1001',
  date: 'Nov 10, 2026',
  subtotal: '450.00',
  tax: '45.00',
  total: '495.00',
  mr: 'MR-2026-0001',
  lineAmount: '450.00',
};

/** The text of a simple invoice, as the PDF will carry it. */
export function invoiceLines(spec: InvoiceSpec = {}): string[] {
  const s = { ...DEFAULTS, ...spec };
  return [
    s.vendor,
    '12 Pipe Lane, Sydney',
    'TAX INVOICE',
    `Invoice No: ${s.number}`,
    `Date: ${s.date}`,
    ...(s.mr ? [`Your reference: ${s.mr}`] : []),
    'Bill to: Harbour View Property Management',
    'Description                Qty   Unit price   Amount',
    `Replace kitchen tap and seal   1   ${s.lineAmount}   ${s.lineAmount}`,
    `Subtotal: $${s.subtotal}`,
    ...(s.tax ? [`GST: $${s.tax}`] : []),
    `Total due: $${s.total}`,
    'Payment within 14 days. Thank you for your business.',
  ];
}

/** The model's answer for that invoice, copied as written. */
export function invoiceJson(spec: InvoiceSpec = {}, overrides: Record<string, unknown> = {}): string {
  const s = { ...DEFAULTS, ...spec };
  return JSON.stringify({
    document_type: 'invoice',
    vendor_name: s.vendor,
    invoice_number: s.number,
    invoice_date_as_written: s.date,
    due_date_as_written: null,
    currency_as_written: '$',
    amounts_as_written: { subtotal: s.subtotal, tax: s.tax, total: s.total },
    lines: [{ description: 'Replace kitchen tap and seal', quantity: '1', unit_price: s.lineAmount, amount: s.lineAmount }],
    work_order_references: s.mr ? [s.mr] : [],
    property_reference: null,
    confidence: { vendor_name: 0.95, invoice_number: 0.95, total: 0.95, work_order_references: 0.9 },
    ...overrides,
  });
}

export function pdfAttachment(buffer: Buffer, filename = 'invoice.pdf'): InboundEmail['attachments'][number] {
  return {
    filename,
    mimeType: 'application/pdf',
    bytes: buffer.length,
    checksumSha256: createHash('sha256').update(buffer).digest('hex'),
    content: buffer,
  };
}

let messageCounter = 0;

export function invoiceEmail(input: {
  pdf?: Buffer | null;
  attachments?: InboundEmail['attachments'];
  text?: string | null;
  subject?: string;
  from?: string;
  to?: string[];
  messageId?: string;
} = {}): InboundEmail {
  messageCounter += 1;
  const attachments = input.attachments ?? (input.pdf === null ? [] : [pdfAttachment(input.pdf ?? linesToPdf(invoiceLines()))]);
  return {
    messageId: input.messageId ?? `invoice.${messageCounter}.${Date.now()}@vendor.example`,
    from: { address: input.from ?? 'billing@budiplumbing.example', name: 'Budi Plumbing' },
    to: (input.to ?? [S2_ADDRESS]).map((address) => ({ address, name: null })),
    subject: input.subject ?? 'Invoice attached',
    date: new Date('2026-11-12T01:00:00Z'),
    text: input.text === undefined ? 'Please find our invoice attached.' : input.text,
    html: null,
    inReplyTo: null,
    references: [],
    autoSubmitted: null,
    precedence: null,
    listId: null,
    contentType: null,
    attachments,
  };
}

export type S2Harness = {
  config: Config;
  llm: FakeLlmProvider;
  mail: FakeMailSender;
  send: (email: InboundEmail) => Promise<RouteOutcome>;
  drain: () => Promise<void>;
};

/** The real router and every registered pipeline, with a scripted model. */
export function s2Harness(db: Db, config: Config, llm: FakeLlmProvider): S2Harness {
  const mail = new FakeMailSender();
  return {
    config,
    llm,
    mail,
    send: (email) => routeEmail({ db, config }, email, emailHandlersOf(SYSTEMS)),
    async drain() {
      for (let round = 0; round < 8; round += 1) {
        const outcomes = await runOnce({ db, config, llm, mail }, pipelinesOf(SYSTEMS), { limit: 20 });
        if (outcomes.length === 0) return;
      }
      throw new Error('pipeline did not settle');
    },
  };
}

export async function invoiceStatus(db: Db, tenantId: string): Promise<{ id: string; status: string; review_reasons: string[]; duplicate_of: string | null }[]> {
  return db.query(
    'SELECT id, status, review_reasons, duplicate_of FROM s2_invoices WHERE tenant_id = $1 ORDER BY created_at, id',
    [tenantId],
  );
}

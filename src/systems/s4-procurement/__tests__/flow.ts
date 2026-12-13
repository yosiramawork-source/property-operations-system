/**
 * The whole S4 flow for tests: a sent request for quotes, vendor replies
 * through the real router, and every registered pipeline drained with a
 * scripted model and a fake mail sender.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { routeEmail, type RouteOutcome } from '../../../platform/adapters/email/router.ts';
import { FakeMailSender, type MailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { runOnce } from '../../../platform/orchestration/worker.ts';
import { emailHandlersOf, pipelinesOf } from '../../../platform/system-module.ts';
import type { Db } from '../../../platform/state/db.ts';
import { SYSTEMS } from '../../registry.ts';
import { loadS4Config } from '../domain/config.ts';
import type { VendorReplyExtraction } from '../domain/extraction-schema.ts';
import { ownAddresses } from '../state/own-addresses.ts';
import { createRfqDraft, sendRfq } from '../state/rfqs.ts';
import { S1_ADDRESS, S4_ADDRESS, addOpenWorkOrder, s4TestConfig, seedS4 } from './harness.ts';
import { normalizeMessageId } from '../../../platform/adapters/email/normalize.ts';

export const BUDI = 'quotes@budiplumbing.example';
export const SPARK = 'quotes@spark.example';
export const COOLAIR = 'quotes@coolair.example';

/** The model's answer: a perfect copy of a quote unless told otherwise. */
export function quote(overrides: Partial<VendorReplyExtraction> = {}): string {
  const value: VendorReplyExtraction = {
    message_kind: 'quote',
    total_as_written: '450.00',
    subtotal_as_written: null,
    tax_as_written: null,
    lines: [],
    currency_as_written: 'USD',
    tax_statement_as_written: 'including GST',
    price_condition_as_written: null,
    available_from_as_written: null,
    valid_until_as_written: null,
    confidence: { message_kind: 0.95 },
    ...overrides,
  };
  return JSON.stringify(value);
}

export const QUOTE_TEXT = 'Hi,\n\nOur price for the cartridge replacement is USD 450.00 including GST.\n\nRegards,\nBudi';

/** A quote email whose total the scripted model copies: `USD <amount> including GST`. */
export function quoteText(amount: string): string {
  return `Hi,\n\nOur price for the cartridge replacement is USD ${amount} including GST.\n\nRegards`;
}

/** A model that copies the amount written as `USD <amount> including GST`, or answers "no total". */
export function copyingModel(): FakeLlmProvider {
  return new FakeLlmProvider((request) => {
    const match = request.user.match(/USD ([\d,]+\.\d{2}) including GST/);
    return match ? quote({ total_as_written: match[1]! }) : quote({ total_as_written: null });
  });
}

let counter = 0;
export function vendorEmail(
  input: { from?: string; to?: string[]; subject?: string | null; text?: string | null; inReplyTo?: string | null; messageId?: string; attachments?: InboundEmail['attachments']; date?: Date } = {},
): InboundEmail {
  counter += 1;
  return {
    messageId: input.messageId ?? `reply.${counter}.${Date.now()}@vendor.example`,
    from: { address: input.from ?? BUDI, name: null },
    to: (input.to ?? [S4_ADDRESS]).map((address) => ({ address, name: null })),
    subject: input.subject === undefined ? 'Re: Request for quote' : input.subject,
    date: input.date ?? new Date(),
    text: input.text === undefined ? QUOTE_TEXT : input.text,
    html: null,
    // As the real adapter (parseEml) gives it: without brackets, lower case.
    inReplyTo: input.inReplyTo ? normalizeMessageId(input.inReplyTo) || null : null,
    references: [],
    autoSubmitted: null,
    precedence: null,
    listId: null,
    contentType: null,
    attachments: input.attachments ?? [],
  };
}

export function attachment(content: Buffer, filename: string, mimeType = 'application/pdf'): InboundEmail['attachments'][number] {
  return { filename, mimeType, bytes: content.length, checksumSha256: createHash('sha256').update(content).digest('hex'), content };
}

export type Flow = {
  llm: FakeLlmProvider;
  mail: FakeMailSender;
  send: (email: InboundEmail) => Promise<RouteOutcome>;
  drain: (mail?: MailSender) => Promise<void>;
};

/** The real router and every registered pipeline, with a scripted model and one mail sender kept across drains. */
export function flow(db: Db, tenantId: string, llm: FakeLlmProvider = new FakeLlmProvider([quote()]), mail: FakeMailSender = new FakeMailSender()): Flow {
  const config = s4TestConfig(tenantId);
  return {
    llm,
    mail,
    send: (email) => routeEmail({ db, config }, email, emailHandlersOf(SYSTEMS)),
    async drain(sender: MailSender = mail) {
      for (let round = 0; round < 10; round += 1) {
        const outcomes = await runOnce({ db, config, llm, mail: sender }, pipelinesOf(SYSTEMS), { limit: 20 });
        if (outcomes.length === 0) return;
      }
      throw new Error('pipeline did not settle');
    },
  };
}

export type Invite = { id: string; code: string; messageId: string };
export type Opened = { rfqId: string; code: string; workOrderId: string; reference: string; invites: Record<string, Invite> };

/** A tenant with a sent request for quotes to Budi, Spark and Coolair, and the Message-ID of each invitation. */
export async function openRfq(db: Db, tenantId: string, options: { seed?: boolean } = {}): Promise<Opened> {
  const { propertyId } = options.seed === false ? { propertyId: null } : await seedS4(db, tenantId, { fromAlias: true });
  const { workOrderId, reference } = await addOpenWorkOrder(db, tenantId, { propertyId });
  const vendors = await db.query<{ vendor_id: string; name: string }>('SELECT vendor_id, name FROM s2_vendor_lookup_v1 WHERE tenant_id = $1', [tenantId]);
  const id = (name: string) => vendors.find((v) => v.name === name)!.vendor_id;
  const created = await createRfqDraft(db, {
    tenantId,
    workOrderId,
    scope: 'Replace the kitchen mixer tap cartridge; the tap drips under the sink.',
    vendors: [
      { vendorId: id('Budi Plumbing Services'), email: BUDI },
      { vendorId: id('Spark Electrical Pty Ltd'), email: SPARK },
      { vendorId: id('Coolair HVAC'), email: COOLAIR },
    ],
    actor: 'Sari (tok_sari)',
    ownAddresses: await ownAddresses(db, [S1_ADDRESS]),
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  const { rfqId, code } = created as { rfqId: string; code: string };
  const sent = await sendRfq(db, { tenantId, rfqId, deadlineHours: 72, actor: 'Sari (tok_sari)', config: await loadS4Config(db, tenantId) });
  assert.equal(sent.ok, true);
  const h = flow(db, tenantId, new FakeLlmProvider([]));
  await h.drain();
  const rows = await db.query<{ id: string; code: string; vendor_email: string }>('SELECT id, code, vendor_email FROM s4_rfq_vendors WHERE rfq_id = $1', [rfqId]);
  const invites: Record<string, Invite> = {};
  for (const row of rows) {
    const mail = h.mail.sent.find((m) => m.to === row.vendor_email);
    assert.ok(mail, `invitation to ${row.vendor_email} was sent`);
    invites[row.vendor_email] = { id: row.id, code: row.code, messageId: `<${normalizeMessageId(mail.messageId)}>` };
  }
  return { rfqId, code, workOrderId, reference, invites };
}

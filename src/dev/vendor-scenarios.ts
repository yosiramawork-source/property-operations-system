/**
 * Simulated vendor invoices for the S2 laptop phase (ADR-0009, plan task 9).
 * Pure: given the work orders that exist and a seed, it decides what each
 * vendor sends and what S2 should do with it. scripts/simulate-vendors.ts
 * sends them and compares.
 *
 * The mix is deliberately not all clean (S2 rules §6.5: a generator that is
 * too tidy gives results that are too good): references missing, wrong or
 * in the subject, unfinished work, the wrong vendor, resends, re-typed copies,
 * sums that do not add up, large amounts, scans and quotes.
 */
import type { InvoiceSpec } from './invoice-render.ts';

export type VendorRef = { name: string; aliases: string[] };
export type WorkOrderRef = { reference: string; assignee: string | null; completed: boolean };

export type ScenarioKind =
  | 'clean'
  | 'mr_in_subject'
  | 'body_only'
  | 'no_mr'
  | 'wrong_mr'
  | 'not_completed'
  | 'wrong_vendor'
  | 'resend_same_pdf'
  | 'retyped_copy'
  | 'arithmetic'
  | 'over_limit'
  | 'scan'
  | 'quote';

export type VendorScenario = {
  kind: ScenarioKind;
  subject: string;
  body: string;
  /** The invoice as printed; null for a scan. */
  spec: InvoiceSpec | null;
  /** For a resend: the earlier scenario index whose PDF is sent again, byte for byte. */
  resendOf?: number;
  /** The work order this invoice is about, if any. */
  reference: string | null;
  expect: { status: 'matched' | 'duplicate' | 'needs_review'; reasons?: string[] };
};

const WEIGHTS: [ScenarioKind, number][] = [
  ['clean', 38],
  ['mr_in_subject', 7],
  ['body_only', 3],
  ['no_mr', 8],
  ['wrong_mr', 5],
  ['not_completed', 5],
  ['wrong_vendor', 5],
  ['resend_same_pdf', 7],
  ['retyped_copy', 4],
  ['arithmetic', 5],
  ['over_limit', 4],
  ['scan', 5],
  ['quote', 4],
];

const JOBS = [
  ['Replace kitchen tap and seal', '180.00'],
  ['Clear blocked drain', '240.00'],
  ['Replace light switch and test circuit', '135.00'],
  ['Service split system', '310.00'],
  ['Rekey front door lock', '145.00'],
  ['Cockroach treatment', '220.00'],
  ['Patch and paint wall', '275.00'],
  ['Replace smoke alarm', '95.00'],
  ['Repair leaking shower mixer', '390.00'],
  ['Replace door closer', '210.00'],
] as const;

/** Deterministic pseudo-random numbers (mulberry32), so a seed replays the same wave. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function money(cents: number): string {
  const whole = Math.floor(cents / 100).toLocaleString('en-US');
  return `${whole}.${String(cents % 100).padStart(2, '0')}`;
}

function cents(text: string): number {
  return Math.round(Number(text.replace(/,/g, '')) * 100);
}

const DATE_FORMATS = [
  (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
  (d: Date) => d.toISOString().slice(0, 10),
  (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
  (d: Date) => d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
];

const REFERENCE_LABELS = ['Your reference:', 'Work order:', 'Job reference:', 'Ref:', 'Your ref'];

export function generateVendorScenarios(input: {
  seed: number;
  count: number;
  vendors: VendorRef[];
  /** Completed work orders without an invoice yet, assigned to a vendor of the master. */
  completed: WorkOrderRef[];
  /** Work orders not finished yet. */
  open: WorkOrderRef[];
  /** Numbers already used by earlier waves, per vendor name, so a new wave does not collide by accident. */
  usedNumbers?: Set<string>;
  today: Date;
}): VendorScenario[] {
  const rand = random(input.seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  const total = WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0);
  const completed = [...input.completed];
  const open = [...input.open];
  const used = input.usedNumbers ?? new Set<string>();
  const scenarios: VendorScenario[] = [];

  const vendorFor = (assignee: string | null): VendorRef =>
    input.vendors.find((v) => [v.name, ...v.aliases].some((n) => n.toLowerCase() === (assignee ?? '').toLowerCase())) ?? pick(input.vendors);

  const number = (vendor: VendorRef): string => {
    const prefix = vendor.name.replace(/[^A-Z]/g, '').slice(0, 3) || 'INV';
    for (;;) {
      const candidate = `${prefix}-${1000 + Math.floor(rand() * 9000)}`;
      if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
    }
  };

  const invoice = (vendor: VendorRef, reference: string | null, options: { over?: boolean; wrongSum?: boolean; title?: string } = {}): InvoiceSpec => {
    const [description, price] = pick(JOBS);
    const amount = options.over ? 120_000 + Math.floor(rand() * 50) * 100 : cents(price);
    const tax = Math.round(amount / 10);
    // Dated today: the work orders were just closed, and a date before the S1
    // request was opened would be a date_conflict the scenario does not intend.
    const date = input.today;
    return {
      layout: pick(['standard', 'standard', 'compact', 'letter'] as const),
      ...(options.title ? { title: options.title, numberLabel: 'Quote No:' } : {}),
      vendor: rand() < 0.2 && vendor.aliases[0] ? vendor.aliases[0] : vendor.name,
      number: number(vendor),
      date: pick(DATE_FORMATS)(date),
      referenceLine: reference ? `${pick(REFERENCE_LABELS)} ${reference}` : null,
      lines: [{ description, quantity: '1', unitPrice: money(amount), amount: money(amount) }],
      subtotal: money(amount),
      tax: money(tax),
      total: money(amount + tax + (options.wrongSum ? 1_000 : 0)),
    };
  };

  for (let index = 0; index < input.count; index += 1) {
    let roll = rand() * total;
    let kind: ScenarioKind = 'clean';
    for (const [candidate, weight] of WEIGHTS) {
      roll -= weight;
      if (roll < 0) {
        kind = candidate;
        break;
      }
    }
    const earlier = scenarios.filter((s) => s.spec !== null && s.kind !== 'resend_same_pdf' && s.kind !== 'retyped_copy' && s.expect.status === 'matched');
    if ((kind === 'resend_same_pdf' || kind === 'retyped_copy') && earlier.length === 0) kind = 'clean';
    if (kind === 'not_completed' && open.length === 0) kind = 'no_mr';
    const needsWorkOrder: ScenarioKind[] = ['clean', 'mr_in_subject', 'body_only', 'wrong_vendor', 'arithmetic', 'over_limit', 'quote'];
    if (needsWorkOrder.includes(kind) && completed.length === 0) kind = 'no_mr';

    const scenario = ((): VendorScenario => {
      switch (kind) {
        case 'clean':
        case 'mr_in_subject':
        case 'body_only': {
          const wo = completed.shift()!;
          const vendor = vendorFor(wo.assignee);
          const spec = invoice(vendor, kind === 'mr_in_subject' ? null : wo.reference);
          if (kind === 'body_only') spec.layout = 'body';
          return {
            kind,
            subject: kind === 'mr_in_subject' ? `Invoice ${spec.number} for job ${wo.reference}` : `Invoice ${spec.number}`,
            body: kind === 'body_only' ? '' : 'Hi team, please find our invoice attached. Regards, Accounts',
            spec,
            reference: wo.reference,
            expect: { status: 'matched' },
          };
        }
        case 'over_limit':
        case 'arithmetic':
        case 'quote': {
          const wo = completed.shift()!;
          const vendor = vendorFor(wo.assignee);
          const spec = invoice(vendor, wo.reference, { over: kind === 'over_limit', wrongSum: kind === 'arithmetic', ...(kind === 'quote' ? { title: 'QUOTATION' } : {}) });
          const reason = kind === 'over_limit' ? 'threshold_exceeded' : kind === 'arithmetic' ? 'arithmetic_mismatch' : 'not_an_invoice';
          return { kind, subject: `${kind === 'quote' ? 'Quote' : 'Invoice'} ${spec.number}`, body: 'Attached.', spec, reference: wo.reference, expect: { status: 'needs_review', reasons: [reason] } };
        }
        case 'wrong_vendor': {
          const wo = completed.shift()!;
          const assigned = vendorFor(wo.assignee);
          const other = input.vendors.find((v) => v.name !== assigned.name) ?? assigned;
          const spec = invoice(other, wo.reference);
          return { kind, subject: `Invoice ${spec.number}`, body: 'Attached.', spec, reference: wo.reference, expect: { status: 'needs_review', reasons: ['vendor_mismatch'] } };
        }
        case 'not_completed': {
          const wo = open.shift()!;
          const spec = invoice(vendorFor(wo.assignee), wo.reference);
          return { kind, subject: `Invoice ${spec.number}`, body: 'Attached.', spec, reference: wo.reference, expect: { status: 'needs_review', reasons: ['work_not_completed'] } };
        }
        case 'no_mr': {
          const spec = invoice(pick(input.vendors), null);
          return { kind, subject: `Invoice ${spec.number}`, body: 'Please pay this invoice.', spec, reference: null, expect: { status: 'needs_review', reasons: ['no_reference'] } };
        }
        case 'wrong_mr': {
          const spec = invoice(pick(input.vendors), `MR-2026-${9000 + Math.floor(rand() * 999)}`);
          return { kind, subject: `Invoice ${spec.number}`, body: 'Attached.', spec, reference: null, expect: { status: 'needs_review', reasons: ['reference_not_found'] } };
        }
        case 'scan':
          return { kind, subject: 'Invoice (scanned)', body: 'Scanned copy attached.', spec: null, reference: null, expect: { status: 'needs_review', reasons: ['unreadable'] } };
        case 'resend_same_pdf': {
          const original = pick(earlier);
          return { ...original, kind, subject: `Reminder: ${original.subject}`, body: 'Friendly reminder, this invoice is now due.', resendOf: scenarios.indexOf(original), expect: { status: 'duplicate' } };
        }
        case 'retyped_copy': {
          const original = pick(earlier);
          return {
            ...original,
            kind,
            subject: `COPY ${original.subject}`,
            spec: { ...original.spec!, notes: ['COPY - re-issued for your records'] },
            expect: { status: 'duplicate' },
          };
        }
      }
    })();
    scenarios.push(scenario);
  }
  return scenarios;
}

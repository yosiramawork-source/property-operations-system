/**
 * Synthetic vendor invoices for the S2 golden dataset and the vendor simulator.
 * A spec says what is printed; render() lays it out as text lines and a PDF.
 * Everything here is invented data (S2 rules §5.6: no real invoice anywhere).
 */
import { linesToPdf } from './pdf-writer.ts';

export type InvoiceLineSpec = { description: string; quantity?: string; unitPrice?: string; amount: string };

export type InvoiceSpec = {
  layout?: 'standard' | 'compact' | 'letter' | 'body';
  title?: string;
  vendor: string;
  vendorAddress?: string;
  billTo?: string;
  numberLabel?: string;
  number: string | null;
  dateLabel?: string;
  date: string | null;
  dueDate?: string | null;
  /** The line that carries the work-order reference, printed as is (e.g. "Your ref: MR-2026-0417"). */
  referenceLine?: string | null;
  /** Something that looks like a number but is not the invoice number, e.g. "PO 88231". */
  distractorLine?: string | null;
  currencyPrefix?: string;
  lines: InvoiceLineSpec[];
  subtotal?: string | null;
  taxLabel?: string;
  tax?: string | null;
  total: string | null;
  bankDetails?: boolean;
  notes?: string[];
};

export type RenderedInvoice = { lines: string[]; text: string; pdf: Buffer | null };

export function invoiceText(spec: InvoiceSpec): string[] {
  const c = spec.currencyPrefix ?? '$';
  const money = (value: string): string => `${c}${value}`;
  const head: string[] = [];
  const header = [
    spec.vendor,
    spec.vendorAddress ?? '1 Trade Street, Sydney NSW 2000',
    'ABN 12 345 678 901',
  ];
  const meta = [
    ...(spec.number !== null ? [`${spec.numberLabel ?? 'Invoice No:'} ${spec.number}`] : []),
    ...(spec.date !== null ? [`${spec.dateLabel ?? 'Date:'} ${spec.date}`] : []),
    ...(spec.dueDate ? [`Due: ${spec.dueDate}`] : []),
    ...(spec.referenceLine ? [spec.referenceLine] : []),
    ...(spec.distractorLine ? [spec.distractorLine] : []),
  ];
  const billTo = [`Bill to: ${spec.billTo ?? 'Harbour View Property Management'}`, '50 Quay Road, Sydney NSW 2000'];

  if (spec.layout === 'letter') {
    head.push(...billTo, '', `Dear Accounts Team,`, `Please find below our ${(spec.title ?? 'invoice').toLowerCase()} for recent work.`, '', ...header, ...meta);
  } else if (spec.layout === 'compact') {
    head.push(`${spec.title ?? 'INVOICE'} | ${spec.vendor}`, meta.join(' | '), billTo.join(', '));
  } else {
    head.push(...header, '', spec.title ?? 'TAX INVOICE', ...meta, '', ...billTo, '');
  }

  const body: string[] = ['Description    Qty    Unit price    Amount'];
  for (const line of spec.lines) {
    body.push([line.description, line.quantity ?? '', line.unitPrice ? money(line.unitPrice) : '', money(line.amount)].filter(Boolean).join('    '));
  }
  const totals = [
    ...(spec.subtotal ? [`Subtotal: ${money(spec.subtotal)}`] : []),
    ...(spec.tax ? [`${spec.taxLabel ?? 'GST (10%)'}: ${money(spec.tax)}`] : []),
    ...(spec.total !== null ? [`Total due: ${money(spec.total)}`] : []),
  ];
  const tail = [
    ...(spec.bankDetails ? ['Payment by bank transfer:', 'BSB 062-000  Account 1234 5678  Account name: Trade Payments'] : []),
    ...(spec.notes ?? ['Thank you for your business.']),
  ];
  return [...head, '', ...body, '', ...totals, '', ...tail];
}

export function renderInvoice(spec: InvoiceSpec): RenderedInvoice {
  const lines = invoiceText(spec);
  const text = lines.join('\n');
  return { lines, text, pdf: spec.layout === 'body' ? null : linesToPdf(lines.map((line, index) => (index === 0 ? { text: line, size: 14, bold: true } : line))) };
}

import { createHash } from 'node:crypto';
import { exponentOf, formatMinor } from '../../../shared/money.ts';

/**
 * The CSV a person loads into accounting (design §12). Built only from stored
 * data, in a fixed order, so the same batch always gives the same bytes and a
 * re-download can be checked against the first one.
 */
export const EXPORT_COLUMNS = [
  'batch_id',
  'vendor_name',
  'invoice_number',
  'invoice_date',
  'due_date',
  'currency',
  'subtotal',
  'tax',
  'total',
  'mr_reference',
  'property',
  'unit',
  'matched_by',
  'matched_at',
  's2_invoice_id',
] as const;

export type ExportRow = {
  batch_id: string;
  vendor_name: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string | null;
  currency: string;
  subtotal_minor: number | null;
  tax_minor: number | null;
  total_minor: number;
  mr_reference: string;
  property: string | null;
  unit: string | null;
  matched_by: string;
  matched_at: Date;
  s2_invoice_id: string;
};

/**
 * A cell that a spreadsheet would run as a formula is made inert with a leading
 * apostrophe: vendor names and invoice numbers are written by outsiders.
 */
export function csvCell(value: string | null): string {
  if (value === null) return '';
  const inert = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(inert) ? `"${inert.replace(/"/g, '""')}"` : inert;
}

export function buildExportCsv(rows: readonly ExportRow[]): string {
  const sorted = [...rows].sort(
    (a, b) => a.vendor_name.localeCompare(b.vendor_name, 'en') || a.invoice_number.localeCompare(b.invoice_number, 'en') || a.s2_invoice_id.localeCompare(b.s2_invoice_id),
  );
  const lines = [EXPORT_COLUMNS.join(',')];
  for (const row of sorted) {
    const exponent = exponentOf(row.currency);
    const amount = (minor: number | null): string => (minor === null ? '' : formatMinor(minor, exponent));
    lines.push(
      [
        row.batch_id,
        row.vendor_name,
        row.invoice_number,
        row.invoice_date,
        row.due_date,
        row.currency,
        amount(row.subtotal_minor),
        amount(row.tax_minor),
        amount(row.total_minor),
        row.mr_reference,
        row.property,
        row.unit,
        row.matched_by,
        row.matched_at.toISOString(),
        row.s2_invoice_id,
      ]
        .map((value) => csvCell(value))
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

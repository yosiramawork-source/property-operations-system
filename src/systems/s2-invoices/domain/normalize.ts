import { stripDiacritics } from '../../../shared/text.ts';

/**
 * What only invoices need: invoice numbers and MR references. The vendor-name
 * normalisation and the "is it written" checks moved to src/shared/ for S4
 * (ADR-0017 item 5).
 */

/** "INV-001", "inv 001" and "INV001" are the same invoice number. */
export function normalizeInvoiceNumber(number: string): string {
  return stripDiacritics(number).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * MR references as S1 writes them (`MR-2026-0417`, src/systems/s1-maintenance/
 * domain/status.ts), found by code in the text. Spaces or no separator are
 * accepted; the result is the canonical form, each reference once, in order.
 */
export function findMrReferences(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\bMR[-\s]?(\d{4})[-\s]?(\d{4,})\b/gi)) {
    const canonical = `MR-${match[1]}-${String(Number(match[2])).padStart(4, '0')}`;
    if (!found.includes(canonical)) found.push(canonical);
  }
  return found;
}

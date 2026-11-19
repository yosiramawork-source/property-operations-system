import { collapseWhitespace, stripDiacritics } from '../../../shared/text.ts';

/**
 * Exact matching after normalisation, never fuzzy (S2 rules §2.5). The same
 * function normalises the vendor master, the name on the invoice, and the
 * assignee an S1 coordinator typed, so all three compare on equal terms.
 */
const LEGAL_SUFFIXES = new Set(['inc', 'llc', 'ltd', 'pty', 'co', 'corp', 'company', 'pt', 'cv', 'tbk']);

export function normalizeVendorName(name: string): string {
  const words = collapseWhitespace(
    stripDiacritics(name)
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, ' '),
  )
    .split(' ')
    .filter((word) => word !== '' && !LEGAL_SUFFIXES.has(word));
  return words.join(' ');
}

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

/** Text compared for "is this number really written there": whitespace collapsed, case kept. */
export function containsWritten(sourceText: string, written: string): boolean {
  const needle = collapseWhitespace(written);
  if (needle === '') return false;
  return collapseWhitespace(sourceText).includes(needle);
}

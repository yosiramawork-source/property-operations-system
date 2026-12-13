import { collapseWhitespace, stripDiacritics } from './text.ts';

/**
 * Exact matching after normalisation, never fuzzy (S2 rules §2.5). The same
 * function normalises the vendor master, the name on an invoice, the assignee
 * an S1 coordinator typed, and the vendor on an S4 purchase order, so all of
 * them compare on equal terms. Moved from S2 for S4 (ADR-0017 item 5).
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

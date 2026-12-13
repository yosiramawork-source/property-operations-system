import { collapseWhitespace, stripDiacritics } from '../../../shared/text.ts';
import type { NumberFormat } from './money.ts';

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

/**
 * Text compared for "is this really written there": whitespace collapsed, case
 * kept. A plain substring search, so it is not for amounts: "50.00" is inside
 * "450.00". Amounts use containsWrittenAmount.
 */
export function containsWritten(sourceText: string, written: string): boolean {
  const needle = collapseWhitespace(written);
  if (needle === '') return false;
  return collapseWhitespace(sourceText).includes(needle);
}

const isDigit = (char: string | undefined): boolean => char !== undefined && char >= '0' && char <= '9';

/**
 * Is this amount written in the text as a whole number, not as the end or the
 * start of a longer one (S2 design §6, check 5)? With the tenant's format
 * ("." decimal, "," group): "50.00" is not written in "450.00", "1,250.00" is
 * not written in "21,250.00", and "1,250" is not written in "1,250.75".
 *
 * Before the match: no digit, and no separator with a digit before it. After
 * the match: no digit; and while the number has no decimal part yet, no
 * separator with a digit after it. Currency symbols, codes, letters, spaces
 * and sentence punctuation around the number are fine. A tenant that groups
 * with a space reads "3 450,00" as one number, so there "450,00" counts only
 * where no digit stands before it: that fails towards a person, never towards
 * a match.
 */
export function containsWrittenAmount(sourceText: string, written: string, format: NumberFormat): boolean {
  const needle = collapseWhitespace(written);
  if (needle === '') return false;
  const text = collapseWhitespace(sourceText);
  // collapseWhitespace turned every space-like character into ' ', so a space group separator is ' ' here too.
  const separators: string[] = [format.decimal, format.group].filter((separator) => separator !== '');
  const isSeparator = (char: string | undefined): boolean => char !== undefined && separators.includes(char);
  const startsWithDigit = isDigit(needle[0]);
  const endsWithDigit = isDigit(needle[needle.length - 1]);
  // The number at the end of the needle, e.g. "1,250.00" in "$1,250.00": does it already have its decimal part?
  const trailingNumber = needle.slice(needle.search(new RegExp(`[0-9${separators.map(escapeClass).join('')}]*$`)));
  const hasDecimalPart = trailingNumber.includes(format.decimal);

  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    const continuesBefore = startsWithDigit && (isDigit(text[at - 1]) || (isSeparator(text[at - 1]) && isDigit(text[at - 2])));
    const continuesAfter =
      endsWithDigit && (isDigit(text[end]) || (!hasDecimalPart && isSeparator(text[end]) && isDigit(text[end + 1])));
    if (!continuesBefore && !continuesAfter) return true;
  }
  return false;
}

function escapeClass(char: string): string {
  return char.replace(/[\\\]^-]/g, '\\$&');
}

/**
 * "Is this value really written in the source text?" The model copies values
 * as written; code checks that they are there before anything is decided on
 * them (S2 design §6 check 5, S4 design §6 check 7). Moved from S2 for S4
 * (ADR-0017 item 5).
 */
import type { NumberFormat } from './money.ts';
import { collapseWhitespace } from './text.ts';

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

/** Where a whole amount stands in the text, after whitespace is collapsed. */
export type WrittenAmountAt = { start: number; end: number };

/**
 * Every place where `written` stands in the text as a whole number, not as the
 * end or the start of a longer one. Positions refer to `text`, the source with
 * its whitespace collapsed, so a caller can look at what stands around it (S4
 * check 7 refuses an amount written only with a minus sign or in brackets).
 *
 * Before the match: no digit, and no separator with a digit before it. After
 * the match: no digit; and while the number has no decimal part yet, no
 * separator with a digit after it. Currency symbols, codes, letters, spaces
 * and sentence punctuation around the number are fine.
 */
export function findWrittenAmount(
  sourceText: string,
  written: string,
  format: NumberFormat,
): { text: string; at: WrittenAmountAt[] } {
  const needle = collapseWhitespace(written);
  const text = collapseWhitespace(sourceText);
  if (needle === '') return { text, at: [] };
  // collapseWhitespace turned every space-like character into ' ', so a space group separator is ' ' here too.
  const separators: string[] = [format.decimal, format.group].filter((separator) => separator !== '');
  const isSeparator = (char: string | undefined): boolean => char !== undefined && separators.includes(char);
  const startsWithDigit = isDigit(needle[0]);
  const endsWithDigit = isDigit(needle[needle.length - 1]);
  // The number at the end of the needle, e.g. "1,250.00" in "$1,250.00": does it already have its decimal part?
  const trailingNumber = needle.slice(needle.search(new RegExp(`[0-9${separators.map(escapeClass).join('')}]*$`)));
  const hasDecimalPart = trailingNumber.includes(format.decimal);

  const at: WrittenAmountAt[] = [];
  for (let start = text.indexOf(needle); start !== -1; start = text.indexOf(needle, start + 1)) {
    const end = start + needle.length;
    const continuesBefore = startsWithDigit && (isDigit(text[start - 1]) || (isSeparator(text[start - 1]) && isDigit(text[start - 2])));
    const continuesAfter =
      endsWithDigit && (isDigit(text[end]) || (!hasDecimalPart && isSeparator(text[end]) && isDigit(text[end + 1])));
    if (!continuesBefore && !continuesAfter) at.push({ start, end });
  }
  return { text, at };
}

/**
 * Is this amount written in the text as a whole number, not as the end or the
 * start of a longer one (S2 design §6, check 5)? With the tenant's format
 * ("." decimal, "," group): "50.00" is not written in "450.00", "1,250.00" is
 * not written in "21,250.00", and "1,250" is not written in "1,250.75". A
 * tenant that groups with a space reads "3 450,00" as one number, so there
 * "450,00" counts only where no digit stands before it: that fails towards a
 * person, never towards a match.
 */
export function containsWrittenAmount(sourceText: string, written: string, format: NumberFormat): boolean {
  return findWrittenAmount(sourceText, written, format).at.length > 0;
}

function escapeClass(char: string): string {
  return char.replace(/[\\\]^-]/g, '\\$&');
}

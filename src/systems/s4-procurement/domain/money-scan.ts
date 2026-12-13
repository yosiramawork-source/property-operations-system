/**
 * "Money amounts" in a vendor's text (design §6, checks 7 and 8): a number
 * with a currency symbol or code next to it, or with exactly the currency's
 * number of decimals. Plain numbers are not money: post codes, street numbers
 * and sizes would be caught too (design §6, known limit). Dates, phone
 * numbers, percentages and our own codes are not money either.
 */
import { collapseWhitespace } from '../../../shared/text.ts';
import { parseAmount, type NumberFormat } from '../../../shared/money.ts';

export type MoneyToken = {
  /** The number as written, e.g. "1,250.00". */
  written: string;
  start: number;
  end: number;
  minor: number;
  /** A minus sign, brackets, or "CR" next to it: a credit, never a price. */
  negative: boolean;
  /** Why it counts as money. */
  marker: 'currency' | 'decimals';
};

const CODES = /\b(?:MR|RFQ|PO)-\d{4}-\d{4,}(?:-[A-C])?\b/gi;
const CURRENCY_BEFORE = /(?:\b[A-Z]{3}|US\$|A\$|NZ\$|S\$|C\$|Rp\.?|[$€£¥])\s?-?$/i;
const CURRENCY_AFTER = /^\s?(?:[A-Z]{3}\b|[$€£¥])/;
const CODE_WORDS = new Set(['USD', 'AUD', 'NZD', 'CAD', 'SGD', 'EUR', 'GBP', 'IDR', 'JPY']);

function escapeClass(char: string): string {
  return char.replace(/[\\\]^-]/g, '\\$&');
}

/** The source text as the scanner reads it: whitespace collapsed, our own codes blanked out (same length). */
export function scannableText(source: string): string {
  return collapseWhitespace(source).replace(CODES, (code) => ' '.repeat(code.length));
}

function hasCurrencyBefore(text: string, start: number): boolean {
  const before = text.slice(Math.max(0, start - 6), start);
  const match = before.match(CURRENCY_BEFORE);
  if (!match) return false;
  const word = match[0].replace(/[\s-]/g, '').toUpperCase();
  return !/^[A-Z]{3}$/.test(word) || CODE_WORDS.has(word);
}

/**
 * A code or symbol after the number, unless another number follows it: in a
 * table row "1    USD 380.00" the code belongs to the price, not to the
 * quantity before it.
 */
function hasCurrencyAfter(text: string, end: number): boolean {
  const after = text.slice(end, end + 5);
  const match = after.match(CURRENCY_AFTER);
  if (!match) return false;
  if (/^\s?(?:[A-Z]{3}|[$€£¥])\s?[-(]?\s?\d/i.test(text.slice(end, end + 9))) return false;
  const word = match[0].trim().toUpperCase();
  return !/^[A-Z]{3}$/.test(word) || CODE_WORDS.has(word);
}

function isNegative(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 8), start);
  const after = text.slice(end, end + 4);
  if (/-\s?(?:[A-Z]{3}|US\$|A\$|Rp\.?|[$€£¥])?\s?$/i.test(before) && !/\d-\s?$/.test(before)) return true;
  if (/\(\s?(?:[A-Z]{3}|US\$|A\$|Rp\.?|[$€£¥])?\s?$/i.test(before) && /^\s?(?:[A-Z]{3})?\s?\)/.test(after)) return true;
  if (/^\s?CR\b/i.test(after)) return true;
  return false;
}

/**
 * Every money amount in the text, in order. Numbers are read as maximal runs
 * of digits and the tenant's separators; a run that is not a valid number in
 * that format ("18.12.2026", "1,25") is not money.
 */
export function scanMoney(source: string, format: NumberFormat, exponent: number): { text: string; tokens: MoneyToken[] } {
  const text = scannableText(source);
  const separators = [format.decimal, format.group].filter((s) => s !== '' && s !== ' ').map(escapeClass).join('');
  const groupSpace = format.group === ' ' ? '|\\s(?=\\d{3}(?!\\d))' : '';
  const run = new RegExp(`\\d+(?:(?:[${separators}]${groupSpace})\\d+)*`, 'g');
  const tokens: MoneyToken[] = [];
  for (const match of text.matchAll(run)) {
    const written = match[0];
    const start = match.index!;
    const end = start + written.length;
    // Part of a longer word or code ("A4", "x2"), a percentage, or a time ("10:30").
    if (/[A-Za-z0-9_]/.test(text[start - 1] ?? '') && !/[$€£¥]/.test(text[start - 1] ?? '')) {
      if (!hasCurrencyBefore(text, start)) continue;
    }
    if (/^\s?%/.test(text.slice(end, end + 2)) || /^:\d/.test(text.slice(end, end + 2)) || /\d:$/.test(text.slice(Math.max(0, start - 2), start))) continue;
    const parsed = parseAmount(written, format, exponent);
    if (!parsed.ok) continue;
    const decimals = written.includes(format.decimal) ? written.length - written.lastIndexOf(format.decimal) - 1 : 0;
    const currency = hasCurrencyBefore(text, start) || hasCurrencyAfter(text, end);
    if (!currency && !(exponent > 0 && decimals === exponent)) continue;
    tokens.push({ written, start, end, minor: parsed.minor, negative: isNegative(text, start, end), marker: currency ? 'currency' : 'decimals' });
  }
  return { text, tokens };
}

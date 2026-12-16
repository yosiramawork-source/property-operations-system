/** Deterministic text helpers. No model, no network, no surprises. */

export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

const ADDRESS_ABBREVIATIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bst\b\.?/g, 'street'],
  [/\bstr\b\.?/g, 'street'],
  [/\bave\b\.?/g, 'avenue'],
  [/\brd\b\.?/g, 'road'],
  [/\bblvd\b\.?/g, 'boulevard'],
  [/\bapt\b\.?/g, 'unit'],
  [/\bunit\b\.?/g, 'unit'],
  [/\bfl\b\.?/g, 'floor'],
  [/\bno\b\.?/g, 'number'],
  [/\bjl\b\.?/g, 'jalan'],
];

export function stripDiacritics(input: string): string {
  return input.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * Address normalisation used for matching only (design §4). It never rewrites
 * anything a reporter sees.
 */
export function normalizeAddress(input: string): string {
  let out = stripDiacritics(input).toLowerCase();
  out = out.replace(/[.,/#!$%^&*;:{}=_`~()"'?@+\\]/g, ' ');
  out = out.replace(/-/g, ' ');
  for (const [pattern, replacement] of ADDRESS_ABBREVIATIONS) {
    out = out.replace(pattern, replacement);
  }
  out = out.replace(/\bunit\s+(?=\d)/g, 'unit ');
  return collapseWhitespace(out);
}

export function tokens(input: string): string[] {
  return normalizeAddress(input).split(' ').filter((t) => t.length > 1);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1]! + 1, previous[j]! + 1, previous[j - 1]! + cost);
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * Similarity in 0..1 used by fuzzy property matching and duplicate detection.
 * Takes the best of two cheap measures: token overlap (order-insensitive) and
 * normalised edit distance (handles typos inside a token).
 */
export function similarity(a: string, b: string): number {
  const na = normalizeAddress(a);
  const nb = normalizeAddress(b);
  if (na === nb) return na.length === 0 ? 0 : 1;
  if (na.length === 0 || nb.length === 0) return 0;

  const ta = tokens(na);
  const tb = tokens(nb);
  const setA = new Set(ta);
  const setB = new Set(tb);
  let shared = 0;
  for (const token of setA) if (setB.has(token)) shared += 1;
  const denom = Math.max(setA.size, setB.size);
  const tokenScore = denom === 0 ? 0 : shared / denom;

  const maxLen = Math.max(na.length, nb.length);
  const editScore = 1 - levenshtein(na, nb) / maxLen;

  return Number(Math.max(tokenScore, editScore).toFixed(4));
}

const QUOTE_MARKERS: readonly RegExp[] = [
  /^on .{0,120}wrote:$/i,
  /^-{2,}\s*original message\s*-{2,}$/i,
  /^from:\s.+$/i,
  /^\s*_{5,}\s*$/,
];

/** A mail client breaks a long quote header over at most this many lines. */
const QUOTE_HEADER_MAX_LINES = 3;
const QUOTE_HEADER = /^(?:on|pada) .{0,300}\b(?:wrote|menulis):$/i;
const EMAIL_ADDRESS = /[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/;
const YEAR = /\b20\d{2}\b/;
const TIME_OF_DAY = /\b\d{1,2}[.:]\d{2}\b/;

/**
 * The line a mail client puts above the quoted message, in English or
 * Indonesian, also when it is folded over several lines. It must carry an
 * address, or a year and a time, so a sentence that merely starts with "On" or
 * "Pada" is never mistaken for one.
 */
function startsQuoteHeader(lines: readonly string[], start: number): boolean {
  let header = '';
  for (let i = start; i < Math.min(lines.length, start + QUOTE_HEADER_MAX_LINES); i += 1) {
    const trimmed = lines[i]!.trim();
    if (trimmed.length === 0 || trimmed.startsWith('>')) return false;
    header = header.length === 0 ? trimmed : `${header} ${trimmed}`;
    if (QUOTE_HEADER.test(header)) {
      return EMAIL_ADDRESS.test(header) || (YEAR.test(header) && TIME_OF_DAY.test(header));
    }
  }
  return false;
}

/** Removes the quoted tail of an email reply, keeping the reporter's own words. */
export function stripQuotedReply(input: string): string {
  const lines = input.split(/\r?\n/);
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (QUOTE_MARKERS.some((marker) => marker.test(trimmed))) break;
    if (startsQuoteHeader(lines, index)) break;
    if (trimmed.startsWith('>')) continue;
    kept.push(line);
  }
  const result = collapseWhitespace(kept.join('\n'));
  return result.length > 0 ? result : collapseWhitespace(input);
}

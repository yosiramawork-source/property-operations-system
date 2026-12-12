/**
 * S3's own text normalisation (design §6): lower case, "&" as "and",
 * punctuation as spaces, spaces collapsed. Used for labels, aliases and
 * keywords. S1's address normalisation is not used: full addresses are not
 * matched in phase 1 (PRD Q5), and S3 never imports S1 code.
 */
export function norm(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Whether `needle` appears as whole words in `haystack`; both already through `norm`. */
export function containsPhrase(normalizedHaystack: string, normalizedNeedle: string): boolean {
  if (normalizedNeedle === '') return false;
  return ` ${normalizedHaystack} `.includes(` ${normalizedNeedle} `);
}

/** Subject and body after the platform's normalisation: what every "written in the email" check reads (design §2). */
export function sourceText(subject: string | null, body: string | null): string {
  return [subject, body].filter((part): part is string => Boolean(part && part.trim())).join('\n');
}

function squash(input: string): string {
  return input.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** A model value counts only if it is literally in the email, ignoring case and spacing (design §4 rule 2). */
export function writtenIn(value: string, source: string): boolean {
  const needle = squash(value);
  return needle !== '' && squash(source).includes(needle);
}

/** Text fit to send to the model: 10 to 20,000 characters that are not spaces (design §2). */
export function textUsable(source: string): { usable: boolean; chars: number } {
  const chars = source.replace(/\s/g, '').length;
  return { usable: chars >= 10 && source.length <= 20_000, chars };
}

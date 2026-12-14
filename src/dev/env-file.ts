/**
 * Small, careful edits to a .env file (runbook S4 §7): read one value, set
 * one value, and merge a comma list. Everything else in the file stays as it
 * was: comments, order, blank lines, line endings, and the quote style of a
 * value that is replaced. Node's own parser lets a later line win, so a
 * value is read from the last line with that key and a set changes every
 * line with that key.
 */

const LINE = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/;

type Parsed = { prefix: string; key: string; equals: string; raw: string };

function parseLine(line: string): Parsed | null {
  if (/^\s*#/.test(line)) return null;
  const match = LINE.exec(line);
  if (!match) return null;
  return { prefix: match[1]!, key: match[2]!, equals: match[3]!, raw: match[4]! };
}

function unquote(raw: string): { value: string; quote: '"' | "'" | '' } {
  const text = raw.trim();
  const first = text[0];
  if ((first === '"' || first === "'") && text.lastIndexOf(first) > 0) {
    return { value: text.slice(1, text.lastIndexOf(first)), quote: first };
  }
  return { value: text.replace(/\s+#.*$/, '').trim(), quote: '' };
}

function eolOf(content: string): string {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

export function readEnvValue(content: string, key: string): string | undefined {
  let found: string | undefined;
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseLine(line);
    if (parsed?.key === key) found = unquote(parsed.raw).value;
  }
  return found;
}

/** Replaces the value on every line with `key`, or adds one line at the end. */
export function setEnvValue(content: string, key: string, value: string): string {
  const eol = eolOf(content);
  const lines = content.split(/\r?\n/);
  let replaced = false;
  const next = lines.map((line) => {
    const parsed = parseLine(line);
    if (parsed?.key !== key) return line;
    replaced = true;
    const { quote } = unquote(parsed.raw);
    return `${parsed.prefix}${key}${parsed.equals}${quote}${value}${quote}`;
  });
  if (replaced) return next.join(eol);
  const body = content.length === 0 || content.endsWith('\n') ? content : `${content}${eol}`;
  return `${body}${key}=${value}${eol}`;
}

export function listOf(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** The current list with `add` appended where missing (compared without case). */
export function mergeList(current: string | undefined, add: readonly string[]): { value: string; added: string[] } {
  const entries = listOf(current);
  const seen = new Set(entries.map((entry) => entry.toLowerCase()));
  const added: string[] = [];
  for (const entry of add) {
    if (seen.has(entry.toLowerCase())) continue;
    seen.add(entry.toLowerCase());
    entries.push(entry);
    added.push(entry);
  }
  return { value: entries.join(','), added };
}

/** `name+old@x` or `name@x` with tag `t` gives `name+t@x`, in lower case. */
export function plusAddress(address: string, tag: string): string {
  const [local, domain] = address.trim().toLowerCase().split('@');
  if (!local || !domain) throw new Error(`not an email address: ${address}`);
  return `${local.split('+')[0]}+${tag}@${domain}`;
}

/** The mailbox an address belongs to: `name+tag@x` and `name@x` give `name@x`. */
export function baseAddress(address: string): string {
  const [local, domain] = address.trim().toLowerCase().split('@');
  return `${(local ?? '').split('+')[0]}@${domain ?? ''}`;
}

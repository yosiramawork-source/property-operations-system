const SECRET_KEYS = /password|passwd|secret|token|api[_-]?key|authorization/i;
const EMAIL = /([a-z0-9._%+-]+)@([a-z0-9.-]+\.[a-z]{2,})/gi;
const PHONE = /(\+\d{1,3})[\s-]?(\d{2,4})[\s-]?(\d{3,4})[\s-]?(\d{2,4})/g;

/** Emails and phone numbers are redacted before they reach a log line. */
export function redact(value: string): string {
  return value
    .replace(EMAIL, (_match, local: string, domain: string) => `${local.slice(0, 1)}***@${domain}`)
    .replace(PHONE, (match: string, cc: string) => {
      const digits = match.replace(/\D/g, '');
      return `${cc}***${digits.slice(-2)}`;
    });
}

function sanitize(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SECRET_KEYS.test(key)) {
      out[key] = '[redacted]';
      continue;
    }
    if (typeof value === 'string') {
      out[key] = redact(value);
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = sanitize(value as Record<string, unknown>);
      continue;
    }
    out[key] = value;
  }
  return out;
}

export type LogLevel = 'info' | 'warn' | 'error';

/**
 * One JSON object per line, with the fields the platform commits to
 * (context/design.md §7). Redaction happens here, not at every call site.
 */
export function log(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const line = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...sanitize(fields),
  };
  const serialized = JSON.stringify(line);
  if (level === 'error') console.error(serialized);
  else console.log(serialized);
}

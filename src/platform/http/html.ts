import type { Response } from 'express';

/**
 * Server-rendered HTML for the operator pages (T-E1). Every interpolated value
 * is escaped unless it is already SafeHtml, because most of what these pages
 * show was written by whoever sent an email: a subject line is attacker input.
 */
export class SafeHtml {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

function render(value: unknown): string {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  return escapeHtml(value);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0]!;
  values.forEach((value, index) => {
    out += render(value) + strings[index + 1]!;
  });
  return new SafeHtml(out);
}

export function formatTime(value: unknown): string {
  if (value === null || value === undefined) return '—';
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const STYLE = `
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; color: #1d2329; background: #f6f7f9; }
  header { background: #1d2329; color: #fff; padding: 10px 24px; display: flex; gap: 24px; align-items: center; flex-wrap: wrap; }
  header a { color: #fff; } header form { margin-left: auto; }
  main { max-width: 1100px; margin: 0 auto; padding: 16px 24px 48px; }
  table { border-collapse: collapse; width: 100%; background: #fff; margin: 8px 0 24px; }
  th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid #e3e6ea; vertical-align: top; }
  th { background: #eef0f3; font-weight: 600; }
  section { background: #fff; border: 1px solid #e3e6ea; border-radius: 6px; padding: 12px 16px; margin: 16px 0; }
  pre { white-space: pre-wrap; word-break: break-word; background: #f6f7f9; padding: 8px; }
  label { display: block; margin: 6px 0 2px; font-weight: 600; }
  input, select, textarea { font: inherit; padding: 4px 6px; max-width: 100%; }
  button { font: inherit; padding: 6px 14px; cursor: pointer; }
  .notice { background: #e7f6ec; border: 1px solid #9fd5b0; padding: 8px 12px; }
  .error { background: #fdecec; border: 1px solid #f0a8a8; padding: 8px 12px; }
  .emergency { color: #b00020; font-weight: 700; } .urgent { color: #a35200; font-weight: 600; }
  .muted { color: #5f6b76; } .row { display: flex; gap: 16px; flex-wrap: wrap; }
`;

export type NavLink = { href: string; label: string };

let navLinks: readonly NavLink[] = [{ href: '/ui', label: 'Queue' }];

/**
 * The links in the page header, one per system that has pages (ADR-0011).
 * Set once at start-up from the system registry; the platform does not know
 * the systems itself.
 */
export function setNavLinks(links: readonly NavLink[]): void {
  if (links.length > 0) navLinks = [...links];
}

export function page(input: {
  title: string;
  body: SafeHtml;
  operator?: { actorId: string; role: string } | null;
  notice?: string | null;
  error?: string | null;
}): SafeHtml {
  const nav = input.operator
    ? html`${navLinks.map((link) => html`<a href="${link.href}">${link.label}</a>`)}
        <span class="muted">${input.operator.actorId} · ${input.operator.role}</span>
        <form method="post" action="/ui/logout"><button type="submit">Log out</button></form>`
    : html``;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${input.title} · Operator Platform</title>
<style>${new SafeHtml(STYLE)}</style>
</head>
<body>
<header><strong>Operator Platform</strong>${nav}</header>
<main>
${input.notice ? html`<p class="notice" role="status">${input.notice}</p>` : ''}
${input.error ? html`<p class="error" role="alert">${input.error}</p>` : ''}
<h1>${input.title}</h1>
${input.body}
</main>
</body>
</html>`;
}

/**
 * No script runs on these pages, so the policy allows none. Inline styles only
 * for the single <style> block above.
 */
export function sendHtml(response: Response, status: number, body: SafeHtml): void {
  response
    .status(status)
    .set({
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'cache-control': 'no-store',
    })
    .send(body.value);
}

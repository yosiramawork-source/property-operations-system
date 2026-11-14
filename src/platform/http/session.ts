import type { Request, Response } from 'express';

/**
 * Browser session for the operator pages (T-E1). The cookie carries the
 * operator's own API token, so a page acts with exactly the identity and role
 * that token has, and revoking the token ends the session.
 *
 * - HttpOnly: no script can read it (and the pages run no script).
 * - SameSite=Strict: a request started from another site does not carry it.
 * - Secure: only sent over HTTPS (browsers also accept it on localhost).
 * - Path=/ui: never sent to the JSON API, which keeps bearer tokens only.
 */
export const SESSION_COOKIE = 'op_session';
const SESSION_SECONDS = 8 * 60 * 60;

export function readSessionCookie(request: Request): string | null {
  const header = request.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE) {
      const value = decodeURIComponent(rest.join('='));
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function setSessionCookie(response: Response, token: string): void {
  response.append(
    'set-cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/ui; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`,
  );
}

export function clearSessionCookie(response: Response): void {
  response.append('set-cookie', `${SESSION_COOKIE}=; Path=/ui; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
}

/**
 * Second line of defence against cross-site form posts, after SameSite: a
 * state-changing request must say it came from this host. A request with
 * neither Origin nor Referer is refused rather than trusted.
 */
export function isSameOrigin(request: Request): boolean {
  const host = request.headers.host;
  if (!host) return false;
  const source = request.headers.origin ?? request.headers.referer;
  if (!source || source === 'null') return false;
  try {
    return new URL(source).host === host;
  } catch {
    return false;
  }
}

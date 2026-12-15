import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import type { Db } from '../state/db.ts';
import type { Config } from '../config.ts';
import { ContractBrokenError } from '../../shared/errors.ts';
import { authenticate, createRateLimiter, type AuthContext } from './auth.ts';
import { html, page, sendHtml } from './html.ts';
import { clearSessionCookie, isSameOrigin, readSessionCookie, setSessionCookie } from './session.ts';

export type ServerDeps = { db: Db; config: Config };

export function fail(response: Response, status: number, code: string, message: string): void {
  response.status(status).json({ error: message, code });
}

export function authOf(response: Response): AuthContext {
  const auth = response.locals.auth as AuthContext | undefined;
  if (!auth) throw new Error('route requires authentication but none was attached');
  return auth;
}

const isUiPath = (request: Request): boolean => request.path === '/ui' || request.path.startsWith('/ui/');
const isSafeMethod = (request: Request): boolean => request.method === 'GET' || request.method === 'HEAD';

function loginPage(response: Response, status: number, error: string | null): void {
  sendHtml(
    response,
    status,
    page({
      title: 'Sign in',
      error,
      body: html`<section>
        <form method="post" action="/ui/login">
          <label for="token">Operator token</label>
          <input id="token" name="token" type="password" autocomplete="current-password" required size="60">
          <p class="muted">Your personal token from <code>npm run token</code>. The shared bootstrap token is not accepted here.</p>
          <button type="submit">Sign in</button>
        </form>
      </section>`,
    }),
  );
}

/**
 * Who is calling, and may they reach this tenant? Shared by the bearer API and
 * the cookie pages so both enforce the same rules.
 */
async function resolveOperator(
  deps: ServerDeps,
  token: string,
): Promise<{ auth: AuthContext } | { problem: 'invalid' | 'wrong_tenant' }> {
  const auth = await authenticate(deps.db, `Bearer ${token}`, deps.config.internalApiToken);
  if (!auth) return { problem: 'invalid' };
  // Routes serve the tenant this process is configured for. A token issued to
  // another tenant is valid, but not here (context/rules.md §5.2). The
  // bootstrap token carries no tenant and is the local-work exception.
  if (auth.tenantId !== null && auth.tenantId !== deps.config.tenantId) return { problem: 'wrong_tenant' };
  return { auth };
}

/**
 * HTTP shell only: body limits, health check, token authentication (bearer for
 * the JSON API, a session cookie for the /ui pages), rate limiting, error
 * shape. Business routes are registered by the system that owns them, so the
 * platform never imports system code (context/architecture.md §2).
 */
export function createServer(
  deps: ServerDeps,
  register: (app: express.Express, deps: ServerDeps) => void,
  options: { rateLimit?: { limit: number; windowMs: number } } = {},
): express.Express {
  const app = express();
  const limiter = createRateLimiter(options.rateLimit ?? { limit: 120, windowMs: 60_000 });

  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));

  app.get('/healthz', (_request, response) => {
    response.json({ ok: true });
  });

  app.get('/ui/login', (_request, response) => loginPage(response, 200, null));

  app.post('/ui/login', async (request: Request, response: Response) => {
    if (!isSameOrigin(request)) {
      loginPage(response, 403, 'This form must be sent from this site.');
      return;
    }
    const token = typeof request.body?.token === 'string' ? request.body.token.trim() : '';
    const resolved = token === '' ? { problem: 'invalid' as const } : await resolveOperator(deps, token);
    if ('problem' in resolved) {
      loginPage(response, 401, resolved.problem === 'wrong_tenant' ? 'This token belongs to a different tenant.' : 'That token is not valid.');
      return;
    }
    // The pages record who decided what; a shared credential would hide that.
    if (resolved.auth.tokenId === 'env') {
      loginPage(response, 401, 'Use your personal operator token, not the shared bootstrap token.');
      return;
    }
    setSessionCookie(response, token);
    response.redirect(303, '/ui');
  });

  app.post('/ui/logout', (request: Request, response: Response) => {
    if (!isSameOrigin(request)) {
      loginPage(response, 403, 'This form must be sent from this site.');
      return;
    }
    clearSessionCookie(response);
    response.redirect(303, '/ui/login');
  });

  app.use(async (request: Request, response: Response, next: NextFunction) => {
    try {
      const header = request.header('authorization');
      const bearer = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
      // The session cookie only counts for the pages. The JSON API keeps
      // bearer tokens, so a browser cookie can never drive it.
      const cookie = isUiPath(request) ? readSessionCookie(request) : null;
      const token = bearer || cookie;

      const resolved = token ? await resolveOperator(deps, token) : { problem: 'invalid' as const };
      if ('problem' in resolved) {
        if (isUiPath(request)) {
          if (cookie) clearSessionCookie(response);
          if (isSafeMethod(request)) response.redirect(303, '/ui/login');
          else loginPage(response, 401, 'Your session has ended. Sign in again.');
          return;
        }
        if (resolved.problem === 'wrong_tenant') fail(response, 403, 'wrong_tenant', 'this token belongs to a different tenant');
        else fail(response, 401, 'unauthorized', 'missing or invalid bearer token');
        return;
      }
      const auth = resolved.auth;

      if (!bearer && cookie && !isSafeMethod(request) && !isSameOrigin(request)) {
        sendHtml(response, 403, page({ title: 'Refused', error: 'This form must be sent from this site.', body: html`` }));
        return;
      }

      const verdict = limiter(auth.tokenId);
      if (!verdict.allowed) {
        response.setHeader('Retry-After', String(verdict.retryAfterSeconds));
        fail(response, 429, 'rate_limited', `too many requests; retry in ${verdict.retryAfterSeconds}s`);
        return;
      }
      response.locals.auth = auth;
      next();
    } catch (error) {
      next(error);
    }
  });

  register(app, deps);

  app.use((error: unknown, request: Request, response: Response, _next: NextFunction) => {
    const message = error instanceof Error ? error.message : String(error);
    // The request was fine; another system's view is not (laptop phase S4, finding 10).
    const [status, code, title] = error instanceof ContractBrokenError ? ([503, 'contract_broken', 'Temporarily unavailable'] as const) : ([500, 'internal_error', 'Something went wrong'] as const);
    if (isUiPath(request)) {
      sendHtml(response, status, page({ title, error: message, body: html`<p><a href="/ui">Back to the queue</a></p>` }));
      return;
    }
    fail(response, status, code, message);
  });

  return app;
}

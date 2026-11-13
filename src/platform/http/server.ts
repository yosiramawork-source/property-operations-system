import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import type { Db } from '../state/db.ts';
import type { Config } from '../config.ts';
import { authenticate, createRateLimiter, type AuthContext } from './auth.ts';

export type ServerDeps = { db: Db; config: Config };

export function fail(response: Response, status: number, code: string, message: string): void {
  response.status(status).json({ error: message, code });
}

export function authOf(response: Response): AuthContext {
  const auth = response.locals.auth as AuthContext | undefined;
  if (!auth) throw new Error('route requires authentication but none was attached');
  return auth;
}

/**
 * HTTP shell only: JSON body limit, health check, token authentication, rate
 * limiting, error shape. Business routes are registered by the system that owns
 * them, so the platform never imports system code (context/architecture.md §2).
 */
export function createServer(
  deps: ServerDeps,
  register: (app: express.Express, deps: ServerDeps) => void,
  options: { rateLimit?: { limit: number; windowMs: number } } = {},
): express.Express {
  const app = express();
  const limiter = createRateLimiter(options.rateLimit ?? { limit: 120, windowMs: 60_000 });

  app.use(express.json({ limit: '64kb' }));

  app.get('/healthz', (_request, response) => {
    response.json({ ok: true });
  });

  app.use(async (request: Request, response: Response, next: NextFunction) => {
    try {
      const auth = await authenticate(deps.db, request.header('authorization'), deps.config.internalApiToken);
      if (!auth) {
        fail(response, 401, 'unauthorized', 'missing or invalid bearer token');
        return;
      }
      // Routes serve the tenant this process is configured for. A token issued
      // to another tenant is valid, but not here (context/rules.md §5.2). The
      // bootstrap token carries no tenant and is the local-work exception.
      if (auth.tenantId !== null && auth.tenantId !== deps.config.tenantId) {
        fail(response, 403, 'wrong_tenant', 'this token belongs to a different tenant');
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

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const message = error instanceof Error ? error.message : String(error);
    fail(response, 500, 'internal_error', message);
  });

  return app;
}

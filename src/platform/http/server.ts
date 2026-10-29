import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { Db } from '../state/db.ts';
import type { Config } from '../config.ts';

export type ServerDeps = { db: Db; config: Config };

export function authorized(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const provided = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export function fail(response: Response, status: number, code: string, message: string): void {
  response.status(status).json({ error: message, code });
}

/**
 * HTTP shell only: JSON body limit, health check, bearer auth, error shape.
 * Business routes are registered by the system that owns them, so the platform
 * never imports system code (context/architecture.md §2).
 */
export function createServer(
  deps: ServerDeps,
  register: (app: express.Express, deps: ServerDeps) => void,
): express.Express {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/healthz', (_request, response) => {
    response.json({ ok: true });
  });

  app.use((request: Request, response: Response, next: NextFunction) => {
    if (!authorized(request.header('authorization'), deps.config.internalApiToken)) {
      fail(response, 401, 'unauthorized', 'missing or invalid bearer token');
      return;
    }
    next();
  });

  register(app, deps);

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const message = error instanceof Error ? error.message : String(error);
    fail(response, 500, 'internal_error', message);
  });

  return app;
}

/**
 * Operator identity and request throttling.
 *
 * The important property: `audit_log.actor_id` comes from a stored token, not
 * from a header the caller can invent. The shared env token remains as a
 * bootstrap credential for local work, and it identifies itself as `bootstrap`.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../state/db.ts';
import { newId } from '../../shared/ids.ts';

export type OperatorRole = 'admin' | 'coordinator' | 'property_manager';

export type AuthContext = {
  tokenId: string;
  actorId: string;
  role: OperatorRole;
  tenantId: string | null;
};

type TokenRow = {
  id: string;
  tenant_id: string;
  label: string;
  role: OperatorRole;
};

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateToken(): string {
  return `opt_${randomBytes(32).toString('base64url')}`;
}

export function tokenPrefix(token: string): string {
  return token.slice(0, 12);
}

export async function issueToken(
  db: Db,
  input: { tenantId: string; label: string; role: OperatorRole; token?: string },
): Promise<{ id: string; token: string; prefix: string }> {
  const token = input.token ?? generateToken();
  const id = newId('tok');
  await db.query(
    `INSERT INTO api_tokens (id, tenant_id, label, token_hash, prefix, role)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, input.tenantId, input.label, hashToken(token), tokenPrefix(token), input.role],
  );
  return { id, token, prefix: tokenPrefix(token) };
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Resolves the bearer token to an operator. Returns null for anything that is
 * not a live token: missing header, revoked token, unknown token, wrong shape.
 */
export async function authenticate(
  db: Db,
  authorizationHeader: string | undefined,
  bootstrapToken: string,
): Promise<AuthContext | null> {
  if (!authorizationHeader?.startsWith('Bearer ')) return null;
  const presented = authorizationHeader.slice('Bearer '.length).trim();
  if (presented.length === 0) return null;

  if (bootstrapToken.length > 0 && constantTimeEquals(presented, bootstrapToken)) {
    return { tokenId: 'env', actorId: 'bootstrap', role: 'admin', tenantId: null };
  }

  const rows = await db.query<TokenRow>(
    `SELECT id, tenant_id, label, role FROM api_tokens
      WHERE token_hash = $1 AND revoked_at IS NULL`,
    [hashToken(presented)],
  );
  const row = rows[0];
  if (!row) return null;

  await db.query('UPDATE api_tokens SET last_used_at = now() WHERE id = $1', [row.id]);
  return {
    tokenId: row.id,
    actorId: `${row.label} (${row.id})`,
    role: row.role,
    tenantId: row.tenant_id,
  };
}

export type RateLimiter = (key: string, now?: Date) => { allowed: boolean; retryAfterSeconds: number };

/**
 * Fixed-window limiter. Deliberately per-process: phase 1a runs one API
 * process per client, and a distributed limiter would be infrastructure the
 * system does not have yet. Documented in the runbook rather than pretended.
 */
export function createRateLimiter(options: { limit: number; windowMs: number }): RateLimiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (key: string, now: Date = new Date()) => {
    const nowMs = now.getTime();
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= nowMs) {
      buckets.set(key, { count: 1, resetAt: nowMs + options.windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    bucket.count += 1;
    if (bucket.count > options.limit) {
      return { allowed: false, retryAfterSeconds: Math.ceil((bucket.resetAt - nowMs) / 1000) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

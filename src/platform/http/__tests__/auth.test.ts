import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { authenticate, createRateLimiter, generateToken, hashToken, issueToken } from '../auth.ts';
import { resetDb, seedTenant, testDb } from '../../state/__tests__/test-db.ts';
import type { Db } from '../../state/db.ts';

const TENANT = 'tnt_auth';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT });
});

afterEach(async () => {
  await db.close();
});

test('auth: an issued token authenticates and identifies its operator', async () => {
  const issued = await issueToken(db, { tenantId: TENANT, label: 'Andi', role: 'coordinator' });
  const auth = await authenticate(db, `Bearer ${issued.token}`, '');
  assert.ok(auth);
  assert.equal(auth.role, 'coordinator');
  assert.equal(auth.tenantId, TENANT);
  assert.match(auth.actorId, /^Andi \(tok_/);
});

test('auth: only the hash is stored', async () => {
  const issued = await issueToken(db, { tenantId: TENANT, label: 'Andi', role: 'coordinator' });
  const rows = await db.query<{ token_hash: string; prefix: string }>(
    'SELECT token_hash, prefix FROM api_tokens WHERE id = $1',
    [issued.id],
  );
  assert.equal(rows[0]!.token_hash, hashToken(issued.token));
  assert.notEqual(rows[0]!.token_hash, issued.token);
  assert.ok(issued.token.startsWith(rows[0]!.prefix));
});

test('auth: a revoked token stops working immediately', async () => {
  const issued = await issueToken(db, { tenantId: TENANT, label: 'Andi', role: 'coordinator' });
  await db.query('UPDATE api_tokens SET revoked_at = now() WHERE id = $1', [issued.id]);
  assert.equal(await authenticate(db, `Bearer ${issued.token}`, ''), null);
});

test('auth: garbage, empty and missing headers are rejected', async () => {
  assert.equal(await authenticate(db, undefined, ''), null);
  assert.equal(await authenticate(db, 'Bearer ', ''), null);
  assert.equal(await authenticate(db, 'Basic abc', ''), null);
  assert.equal(await authenticate(db, `Bearer ${generateToken()}`, ''), null);
});

test('auth: the env token still works and identifies itself as bootstrap', async () => {
  const auth = await authenticate(db, 'Bearer dev-token', 'dev-token');
  assert.ok(auth);
  assert.equal(auth.actorId, 'bootstrap');
  assert.equal(auth.role, 'admin');
});

test('auth: two operators never share an actor id', async () => {
  const first = await issueToken(db, { tenantId: TENANT, label: 'Andi', role: 'coordinator' });
  const second = await issueToken(db, { tenantId: TENANT, label: 'Budi', role: 'coordinator' });
  const a = await authenticate(db, `Bearer ${first.token}`, '');
  const b = await authenticate(db, `Bearer ${second.token}`, '');
  assert.notEqual(a?.actorId, b?.actorId);
});

test('rate limiter: blocks after the limit and resets after the window', () => {
  const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });
  const now = new Date('2026-10-28T10:00:00Z');
  assert.equal(limiter('tok_1', now).allowed, true);
  assert.equal(limiter('tok_1', now).allowed, true);
  assert.equal(limiter('tok_1', now).allowed, true);
  const blocked = limiter('tok_1', now);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);

  assert.equal(limiter('tok_2', now).allowed, true, 'other tokens have their own bucket');
  assert.equal(limiter('tok_1', new Date(now.getTime() + 60_001)).allowed, true);
});

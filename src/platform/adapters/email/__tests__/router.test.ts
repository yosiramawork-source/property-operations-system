import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { loadConfig, type Config } from '../../../config.ts';
import { resetDb, seedTenant, testDb, TEST_DATABASE_URL } from '../../../state/__tests__/test-db.ts';
import type { Db } from '../../../state/db.ts';
import type { InboundEmail } from '../normalize.ts';
import { isSettled, routeBatch, routeEmail, type EmailHandler } from '../router.ts';

// The platform router with stand-in systems: it must not know what S1 or S2 do
// with a message, only which of them owns the address (ADR-0011).

const TENANT = 'tnt_router';
const OTHER = 's2-test';
let db: Db;

function config(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    DATABASE_URL: TEST_DATABASE_URL,
    TENANT_ID: TENANT,
    INTERNAL_API_TOKEN: 'test-token',
    MAIL_MODE: 'fixture',
    FIXTURE_EMAIL_DIR: path.join(process.cwd(), 'fixtures', 'email'),
    SELF_ADDRESSES: 'maintenance@example.com',
    LLM_MODE: 'fake',
    LLM_MODEL: 'fake-model',
    ...overrides,
  });
}

function email(to: string[], overrides: Partial<InboundEmail> = {}): InboundEmail {
  return {
    messageId: `msg.${to.join('.')}@mail.example.com`,
    from: { address: 'vendor@example.net', name: null },
    to: to.map((address) => ({ address, name: null })),
    subject: 'Hello',
    date: new Date('2026-11-19T00:00:00Z'),
    text: 'Body',
    html: null,
    inReplyTo: null,
    references: [],
    autoSubmitted: null,
    precedence: null,
    listId: null,
    contentType: null,
    attachments: [],
    ...overrides,
  };
}

/** A handler that only records who it was called for. */
function recorder(): { calls: string[]; handler: EmailHandler<{ kind: 'created' }> } {
  const calls: string[] = [];
  return {
    calls,
    handler: async (_deps, message, route) => {
      calls.push(`${route.tenant.tenantId}/${route.systemKey}/${route.address}/${message.messageId}`);
      return { kind: 'created' };
    },
  };
}

async function enableOtherSystem(addresses: string[], status = 'active'): Promise<void> {
  await db.query(
    `INSERT INTO tenant_systems (id, tenant_id, system_key, status, config) VALUES ($1, $2, $3, $4, $5)`,
    [`tns_${TENANT}_other`, TENANT, OTHER, status, JSON.stringify({ inbound_addresses: addresses })],
  );
}

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
});

afterEach(async () => {
  await db.close();
});

test('router: each message goes to the system that owns its address, and only there', async () => {
  await enableOtherSystem(['maintenance+invoices@example.com']);
  const s1 = recorder();
  const other = recorder();
  const handlers = { 's1-maintenance': s1.handler, [OTHER]: other.handler };

  const toS1 = await routeEmail({ db, config: config() }, email(['Maintenance@Example.com']), handlers);
  const toOther = await routeEmail({ db, config: config() }, email(['maintenance+invoices@example.com']), handlers);

  assert.equal(toS1.kind, 'routed');
  assert.equal(toOther.kind, 'routed');
  assert.deepEqual(s1.calls, [`${TENANT}/s1-maintenance/maintenance@example.com/msg.Maintenance@Example.com@mail.example.com`]);
  assert.deepEqual(other.calls, [`${TENANT}/${OTHER}/maintenance+invoices@example.com/msg.maintenance+invoices@example.com@mail.example.com`]);
  assert.equal(isSettled(toS1), true);
  assert.equal(isSettled(toOther), true);
});

test('router: a message to the addresses of two systems reaches both, each once', async () => {
  await enableOtherSystem(['maintenance+invoices@example.com']);
  const s1 = recorder();
  const other = recorder();
  const message = email(['maintenance@example.com', 'maintenance+invoices@example.com', 'MAINTENANCE@example.com']);

  const outcome = await routeEmail({ db, config: config() }, message, { 's1-maintenance': s1.handler, [OTHER]: other.handler });

  assert.equal(outcome.kind, 'routed');
  assert.deepEqual(
    outcome.kind === 'routed' ? outcome.results.map((result) => result.systemKey) : [],
    ['s1-maintenance', OTHER],
  );
  assert.equal(s1.calls.length, 1);
  assert.equal(other.calls.length, 1);
});

test('router: an unknown address, or a system with no handler here, leaves the message unread', async () => {
  await enableOtherSystem(['maintenance+invoices@example.com']);
  const s1 = recorder();

  const unknown = await routeEmail({ db, config: config() }, email(['nobody@example.com']), { 's1-maintenance': s1.handler });
  assert.deepEqual(unknown, { kind: 'unknown_recipient', address: 'nobody@example.com' });
  assert.equal(isSettled(unknown), false);

  // Only the other system owns this address, and this process cannot handle it.
  const onlyUnhandled = await routeEmail(
    { db, config: config() },
    email(['maintenance+invoices@example.com']),
    { 's1-maintenance': s1.handler },
  );
  assert.equal(onlyUnhandled.kind, 'unknown_recipient');

  // S1 takes its copy, but the message stays unread for the other system.
  const mixed = await routeEmail(
    { db, config: config() },
    email(['maintenance@example.com', 'maintenance+invoices@example.com']),
    { 's1-maintenance': s1.handler },
  );
  assert.equal(mixed.kind, 'routed');
  assert.deepEqual(mixed.kind === 'routed' ? mixed.unhandled : null, [OTHER]);
  assert.equal(isSettled(mixed), false);
  assert.equal(s1.calls.length, 1);
});

test('router: a paused system receives nothing', async () => {
  await enableOtherSystem(['maintenance+invoices@example.com'], 'paused');
  const other = recorder();
  const outcome = await routeEmail({ db, config: config() }, email(['maintenance+invoices@example.com']), { [OTHER]: other.handler });
  assert.equal(outcome.kind, 'unknown_recipient');
  assert.equal(other.calls.length, 0);
});

test('router: one address owned by two systems is a configuration error, not a guess', async () => {
  // Written straight to the table on purpose: enableS1 and its siblings refuse this.
  await enableOtherSystem(['maintenance@example.com']);
  const s1 = recorder();
  const other = recorder();
  await assert.rejects(
    routeEmail({ db, config: config() }, email(['maintenance@example.com']), { 's1-maintenance': s1.handler, [OTHER]: other.handler }),
    /belongs to 2 tenant systems/,
  );
  assert.equal(s1.calls.length + other.calls.length, 0);
});

test('router: the platform filter runs once, before any system sees the message', async () => {
  const s1 = recorder();
  const fromSelf = email(['maintenance@example.com'], { from: { address: 'maintenance@example.com', name: null } });
  const autoReply = email(['maintenance@example.com'], { messageId: 'auto@mail.example.com', autoSubmitted: 'auto-replied' });

  assert.deepEqual(await routeEmail({ db, config: config() }, fromSelf, { 's1-maintenance': s1.handler }), { kind: 'skipped', reason: 'self' });
  assert.deepEqual(await routeEmail({ db, config: config() }, autoReply, { 's1-maintenance': s1.handler }), {
    kind: 'skipped',
    reason: 'auto_submitted',
  });
  assert.equal(s1.calls.length, 0);
});

test('router: a handler that throws stops that message only; the next one is still routed', async () => {
  const s1 = recorder();
  const failing: EmailHandler<{ kind: 'created' }> = async (deps, message, route) => {
    if (message.messageId.startsWith('broken')) throw new Error('disk full');
    return s1.handler(deps, message, route);
  };
  const broken = email(['maintenance@example.com'], { messageId: 'broken@mail.example.com' });
  const healthy = email(['maintenance@example.com'], { messageId: 'healthy@mail.example.com' });

  const outcomes = await routeBatch({ db, config: config() }, [broken, healthy], { 's1-maintenance': failing });

  assert.equal(outcomes[0]!.ok, false);
  assert.equal(outcomes[1]!.ok, true);
  assert.equal(s1.calls.length, 1);
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { Db } from '../db.ts';
import { resetDb, testDb } from './test-db.ts';

// 011 moves each tenant's inbound addresses onto its S1 row (ADR-0011). The
// test database already has 011 applied, so the old shape is written by hand
// and the file's statements are run again on it, as they would run on a
// database that still has data from before.

const MIGRATION = path.resolve(import.meta.dirname, '../../../../migrations/011_inbound_addresses_per_system.sql');
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});

afterEach(async () => {
  await resetDb(db);
  await db.close();
});

async function oldTenant(id: string, addresses: string[], s1Config: Record<string, unknown> | null): Promise<void> {
  await db.query(
    `INSERT INTO tenants (id, name, slug, timezone, settings) VALUES ($1, $1, $1, 'Australia/Sydney', $2)`,
    [id, JSON.stringify({ inbound_addresses: addresses, other_setting: true })],
  );
  if (s1Config) {
    await db.query(
      `INSERT INTO tenant_systems (id, tenant_id, system_key, config) VALUES ($1, $2, 's1-maintenance', $3)`,
      [`tns_${id}`, id, JSON.stringify(s1Config)],
    );
  }
}

async function state(id: string): Promise<{ settings: Record<string, unknown>; config: Record<string, unknown> | null }> {
  const tenant = await db.query<{ settings: Record<string, unknown> }>('SELECT settings FROM tenants WHERE id = $1', [id]);
  const system = await db.query<{ config: Record<string, unknown> }>(
    `SELECT config FROM tenant_systems WHERE tenant_id = $1 AND system_key = 's1-maintenance'`,
    [id],
  );
  return { settings: tenant[0]!.settings, config: system[0]?.config ?? null };
}

test('migration 011: addresses move from the tenant to its S1 row, once, and other data stays', async () => {
  await oldTenant('tnt_a', ['maintenance@a.example'], { thresholds: { category: 0.7 } });
  await oldTenant('tnt_b', ['old@b.example'], { inbound_addresses: ['new@b.example'] });
  await oldTenant('tnt_c', ['orphan@c.example'], null);

  const sql = await readFile(MIGRATION, 'utf8');
  await db.query(sql);
  const once = { a: await state('tnt_a'), b: await state('tnt_b'), c: await state('tnt_c') };
  await db.query(sql);
  const twice = { a: await state('tnt_a'), b: await state('tnt_b'), c: await state('tnt_c') };

  // Copied to S1, removed from the tenant, other keys untouched.
  assert.deepEqual(once.a.config, { thresholds: { category: 0.7 }, inbound_addresses: ['maintenance@a.example'] });
  assert.deepEqual(once.a.settings, { other_setting: true });
  // An S1 row with its own list keeps it; the tenant-level list is dropped.
  assert.deepEqual(once.b.config, { inbound_addresses: ['new@b.example'] });
  assert.deepEqual(once.b.settings, { other_setting: true });
  // No S1 row: nothing is lost.
  assert.equal(once.c.config, null);
  assert.deepEqual(once.c.settings, { inbound_addresses: ['orphan@c.example'], other_setting: true });
  // Running it again changes nothing.
  assert.deepEqual(twice, once);
});

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { createTenant } from '../../../platform/tenancy/onboarding.ts';
import { resolveTenantByInboundAddress } from '../../../platform/tenancy/tenant-context.ts';
import { loadS1Config } from '../domain/system-config.ts';
import { enableS1 } from '../state/tenant-setup.ts';

let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});

afterEach(async () => {
  await db.close();
});

const tenant = {
  id: 'tnt_client',
  name: 'Client Pty Ltd',
  slug: 'client',
  timezone: 'Australia/Sydney',
  monthlyLlmCostUsd: 25,
  inboundAddresses: ['Maintenance@Client.example'],
  actor: 'ops@example.com',
};
const s1 = {
  tenantId: 'tnt_client',
  queueUrl: 'https://ops.client.example/ui',
  coordinatorEmails: ['coordinator@client.example'],
  propertyManagerEmails: ['pm@client.example'],
  actor: 'ops@example.com',
};

test('onboarding: a new client gets a tenant and S1 with the reviewed defaults, and no sample data', async () => {
  assert.equal(await createTenant(db, tenant), 'created');
  assert.equal(await enableS1(db, s1), 'created');

  const config = await loadS1Config(db, 'tnt_client');
  assert.deepEqual(config.thresholds, { category: 0.7, property: 0.85, duplicate: config.thresholds.duplicate, conflictGap: 0.05 });
  assert.equal(config.queueUrl, 'https://ops.client.example/ui');
  assert.deepEqual(config.coordinatorEmails, ['coordinator@client.example']);
  assert.deepEqual(config.propertyManagerEmails, ['pm@client.example']);

  const properties = await db.query('SELECT id FROM s1_properties WHERE tenant_id = $1', ['tnt_client']);
  assert.equal(properties.length, 0);
  const audit = await db.query<{ action: string }>('SELECT action FROM audit_log WHERE tenant_id = $1 ORDER BY created_at', ['tnt_client']);
  assert.deepEqual(audit.map((row) => row.action), ['tenant.created', 's1.enabled']);
});

test('onboarding: mail to the inbound address is routed to the new tenant', async () => {
  await createTenant(db, tenant);
  await enableS1(db, s1);
  const resolved = await resolveTenantByInboundAddress(db, 'maintenance@client.example', 's1-maintenance');
  assert.equal(resolved?.tenantId, 'tnt_client');
});

test('onboarding: running it again changes nothing', async () => {
  await createTenant(db, tenant);
  await enableS1(db, s1);
  assert.equal(await createTenant(db, { ...tenant, name: 'Renamed' }), 'exists');
  assert.equal(await enableS1(db, { ...s1, queueUrl: 'https://other.example/ui' }), 'exists');

  const row = await db.query<{ name: string }>('SELECT name FROM tenants WHERE id = $1', ['tnt_client']);
  assert.equal(row[0]!.name, 'Client Pty Ltd');
  assert.equal((await loadS1Config(db, 'tnt_client')).queueUrl, 'https://ops.client.example/ui');
});

test('onboarding: missing addresses, a bad slug, timezone or link are refused', async () => {
  await assert.rejects(createTenant(db, { ...tenant, inboundAddresses: [] }), /inbound address is required/);
  await assert.rejects(createTenant(db, { ...tenant, slug: 'Bad Slug' }), /slug must be/);
  await assert.rejects(createTenant(db, { ...tenant, timezone: 'Mars/Olympus' }), /unknown timezone/);
  await createTenant(db, tenant);
  await assert.rejects(enableS1(db, { ...s1, coordinatorEmails: [] }), /coordinator email is required/);
  await assert.rejects(
    enableS1(db, { ...s1, coordinatorEmails: ['Maintenance@Client.example'], selfAddresses: ['maintenance@client.example'] }),
    /system's own address/,
  );
  await assert.rejects(db.tx((tx) => enableS1(tx, { ...s1, queueUrl: 'not a url' })), /invalid s1-maintenance config/);
});

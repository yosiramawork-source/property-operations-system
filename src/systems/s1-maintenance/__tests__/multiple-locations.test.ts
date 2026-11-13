import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import type { Db } from '../../../platform/state/db.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { extractionJson, harness, loadEmail, seedProperty, testConfig } from './harness.ts';

const TENANT = 'tnt_locations';
let db: Db;

afterEach(async () => {
  await db.close();
});

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedProperty(db, TENANT, {
    id: 's1prp_hv4b',
    label: 'Harbour View Apartments',
    unit: '4B',
    address: '12 Harbour Street, Sydney',
  });
  await seedProperty(db, TENANT, {
    id: 's1prp_rf5',
    label: 'Riverside Flats',
    unit: '5',
    address: '99 River Road, Sydney',
  });
});

test('locations: a message about two buildings goes to a human, even when the model picked one', async () => {
  const config = testConfig();
  // The model returns only the first location, as DeepSeek did in eval v3.
  const llm = new FakeLlmProvider([
    extractionJson({ property_reference: 'Harbour View Apartments', unit_reference: '4B', urgency: 'urgent' }),
  ]);
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  email.subject = 'Both units affected';
  email.text = 'The hot water is out in unit 4B Harbour View Apartments and also in unit 5 Riverside Flats.';

  await ingestEmail({ db, config }, email);
  await h.drain();

  const request = await db.query<{ status: string; property_id: string | null }>(
    'SELECT status, property_id FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request.length, 1);
  assert.equal(request[0]!.property_id, null, 'no single property is silently chosen');
  assert.notEqual(request[0]!.status, 'triage_ready');

  const orders = await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT]);
  assert.equal(orders.length, 0, 'no work order until a human has seen both locations');

  const tasks = await db.query<{ reason: string; summary: string }>(
    'SELECT reason, summary FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL',
    [TENANT],
  );
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]!.reason, 'rule_conflict');
  assert.match(tasks[0]!.summary, /more than one location/);
  assert.match(tasks[0]!.summary, /Harbour View Apartments, Riverside Flats/);
  assert.match(tasks[0]!.summary, /units: 4B, 5/);

  const matched = await db.query<{ reason: string; payload: { mentioned: { units: string[] } } }>(
    `SELECT reason, payload FROM s1_request_events WHERE tenant_id = $1 AND event_type = 'property_matched'`,
    [TENANT],
  );
  assert.equal(matched[0]!.reason, 'multiple_locations');
  assert.deepEqual(matched[0]!.payload.mentioned.units, ['4B', '5']);
});

test('locations: a message about one location still proceeds on its own', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const email = await loadEmail('01-plain.eml');
  email.subject = 'Leaking tap in unit 4B';
  email.text = 'The kitchen tap in unit 4B at Harbour View Apartments is dripping. Water is pooling under the sink.';

  await ingestEmail({ db, config }, email);
  await h.drain();

  const request = await db.query<{ status: string; property_id: string | null }>(
    'SELECT status, property_id FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request[0]!.status, 'triage_ready');
  assert.equal(request[0]!.property_id, 's1prp_hv4b');
  const tasks = await db.query('SELECT id FROM hitl_tasks WHERE tenant_id = $1', [TENANT]);
  assert.equal(tasks.length, 0);
});

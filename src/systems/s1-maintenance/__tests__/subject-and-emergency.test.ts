import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import type { Db } from '../../../platform/state/db.ts';
import { decideTask } from '../../../platform/hitl/service.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { extractionJson, harness, loadEmail, seedProperty, testConfig } from './harness.ts';

const TENANT = 'tnt_subject';
let db: Db;

afterEach(async () => {
  await db.close();
});

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedProperty(db, TENANT, {
    id: 's1prp_1',
    label: 'Harbour View Apartments',
    unit: '4B',
    address: '12 Harbour Street, Sydney',
  });
});

async function sentTemplates(): Promise<{ template_key: string; to_ref: string }[]> {
  return db.query<{ template_key: string; to_ref: string }>(
    `SELECT template_key, to_ref FROM s1_notifications
      WHERE tenant_id = $1 AND status = 'sent' ORDER BY created_at, id`,
    [TENANT],
  );
}

test('subject: a property named only in the subject line is not thrown away', async () => {
  const config = testConfig();
  const h = harness(db, config);
  const email = await loadEmail('01-plain.eml');
  email.subject = 'Dripping tap at Harbour View Apartments unit 4B';
  email.text = 'The kitchen tap has been dripping all day and water is pooling under the sink.';

  await ingestEmail({ db, config }, email);
  await h.drain();

  const request = await db.query<{ status: string; property_id: string | null }>(
    'SELECT status, property_id FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request[0]!.status, 'triage_ready');
  assert.equal(request[0]!.property_id, 's1prp_1');
});

test('subject: an emergency keyword in the subject line raises urgency', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([extractionJson({ urgency: 'routine' })]);
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  email.subject = 'Gas smell in the stairwell';
  email.text = 'Please send someone to unit 4B at Harbour View Apartments.';

  await ingestEmail({ db, config }, email);
  await h.drain();

  const request = await db.query<{ urgency: string; urgency_source: string }>(
    'SELECT urgency, urgency_source FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request[0]!.urgency, 'emergency');
  assert.equal(request[0]!.urgency_source, 'rule');
});

test('emergency: people are alerted even when the request still needs information', async () => {
  await db.query(
    `UPDATE tenant_systems
        SET config = config || '{"property_manager_emails":["pm@example.com"]}'::jsonb
      WHERE tenant_id = $1`,
    [TENANT],
  );
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({
      property_reference: null,
      unit_reference: null,
      description_normalized: 'Flood in the bathroom, water everywhere',
      urgency: 'routine',
      confidence: { issue_category: 0.9, property_reference: 0 },
    }),
  ]);
  const h = harness(db, config, { llm });
  const email = await loadEmail('02-html-only.eml');
  email.subject = 'Help';
  email.text = 'There is a flood in the bathroom, water everywhere.';

  await ingestEmail({ db, config }, email);
  await h.drain();

  const request = await db.query<{ status: string; urgency: string }>(
    'SELECT status, urgency FROM s1_requests WHERE tenant_id = $1',
    [TENANT],
  );
  assert.equal(request[0]!.status, 'needs_info');
  assert.equal(request[0]!.urgency, 'emergency');

  const sent = await sentTemplates();
  const emergency = sent.filter((row) => row.template_key === 'emergency_alert').map((row) => row.to_ref);
  assert.deepEqual(emergency.sort(), ['coordinator@example.com', 'pm@example.com']);
  assert.ok(sent.some((row) => row.template_key === 'needs_info'), 'the reporter is still asked for the property');
  assert.equal(sent[0]!.template_key, 'emergency_alert', 'the alert goes out before anything else');
});

test('emergency: people are alerted and the reporter is acknowledged while the request waits for a human decision', async () => {
  // Two buildings with a unit 4B: the property is ambiguous and the run parks for a human.
  await seedProperty(db, TENANT, { id: 's1prp_2', label: 'Parkside Court', unit: '4B', address: '1 Park Road' });
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({
      property_reference: null,
      unit_reference: '4B',
      urgency: 'routine',
      confidence: { issue_category: 0.9, property_reference: 0.4 },
    }),
  ]);
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  email.subject = 'Help';
  email.text = 'Sparks are coming from the socket in unit 4B.';

  await ingestEmail({ db, config }, email);
  await h.drain();

  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE tenant_id = $1', [TENANT]);
  assert.equal(run[0]!.status, 'NEEDS_HUMAN');

  const sent = await sentTemplates();
  assert.deepEqual(
    sent.map((row) => `${row.template_key}>${row.to_ref}`),
    ['emergency_alert>coordinator@example.com', 'request_ack>sari@example.com'],
    'the reporter is not left waiting for the decision (chaos test, 18 November 2026)',
  );

  // After the decision the run finishes; the reporter still has one acknowledgement.
  const open = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL', [TENANT]);
  await decideTask(db, { tenantId: TENANT, taskId: open[0]!.id, decision: 'edit', payload: { property_id: 's1prp_1' }, decidedBy: 'coordinator@example.com' });
  await h.drain();
  const after = await sentTemplates();
  assert.equal(after.filter((row) => row.template_key === 'request_ack' && row.to_ref === 'sari@example.com').length, 1);
});

test('emergency: a routine request sends no emergency alert', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const sent = await sentTemplates();
  assert.equal(sent.some((row) => row.template_key === 'emergency_alert'), false);
});

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { FakeLlmProvider, type LlmRequest } from '../../../platform/llm/types.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { checkS3Alerts } from '../alerts.ts';
import { importListings } from '../state/listing-import.ts';
import { applyS3Retention, renderS3Weekly, s3Metrics, s3WeeklyNumbers } from '../report.ts';
import { LISTINGS_CSV, extractionJson, leasingEmail, portalEmail, s3Harness, s3TestConfig, seedS3 } from './harness.ts';

const TENANT = 'tnt_s3ops';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedS3(db, TENANT);
});
afterEach(async () => {
  await db.close();
});

const HOUR = 3_600_000;
const codes = (alerts: { code: string }[]) => alerts.map((a) => a.code).sort();

test('alerts: no vacancy list, a lead not contacted for 4 hours, a review older than 4 hours, a broken contract, a broken config', async () => {
  const now = new Date();
  assert.deepEqual(codes(await checkS3Alerts(db, now)), ['s3_listings_stale'], 'S3 on without any import');

  await importListings(db, { tenantId: TENANT, csv: LISTINGS_CSV, apply: true, actor: 'test' });
  assert.deepEqual(codes(await checkS3Alerts(db, now)), []);
  assert.deepEqual(codes(await checkS3Alerts(db, new Date(now.getTime() + 8 * 24 * HOUR))), ['s3_listings_stale'], 'eight days later the list is stale');

  const h = s3Harness(db, s3TestConfig(TENANT), new FakeLlmProvider((request: LlmRequest) => extractionJson(request.user.includes('vague') ? { confidence: { inquiry_kind: 0.3 } } : {})));
  await h.send(leasingEmail());
  await h.send(leasingEmail({ from: 'vague@example.com', text: 'vague question about something, maybe' }));
  await h.drain();
  assert.deepEqual(codes(await checkS3Alerts(db, new Date(now.getTime() + 3 * HOUR))), [], 'three hours: nothing yet');
  const later = await checkS3Alerts(db, new Date(now.getTime() + 5 * HOUR));
  assert.deepEqual(codes(later), ['s3_lead_uncontacted', 's3_review_backlog']);
  assert.match(later.find((a) => a.code === 's3_lead_uncontacted')!.detail, /1 new lead\(s\) not contacted for more than 4h/);

  await db.query(`UPDATE tenant_systems SET config = config - 'emergency_phone' WHERE tenant_id = $1 AND system_key = 's3-leasing'`, [TENANT]);
  await db.query('ALTER VIEW s1_property_lookup_v1 RENAME COLUMN city TO town');
  try {
    const broken = await checkS3Alerts(db, now);
    assert.deepEqual(codes(broken), ['s3_config_invalid', 's3_contract_broken']);
    assert.equal(broken.find((a) => a.code === 's3_contract_broken')!.severity, 'critical');
  } finally {
    await db.query('ALTER VIEW s1_property_lookup_v1 RENAME COLUMN town TO city');
  }
});

test('weekly report and metrics: replies on time, facts, joined emails, redirects; lead counts are labelled simulation', async () => {
  await importListings(db, { tenantId: TENANT, csv: LISTINGS_CSV, apply: true, actor: 'test' });
  const h = s3Harness(db, s3TestConfig(TENANT), new FakeLlmProvider((request: LlmRequest) =>
    extractionJson(request.user.includes('leaking') ? { inquiry_kind: 'maintenance' } : { listing_codes_as_written: request.user.includes('HV-4B') ? ['HV-4B'] : [] }),
  ));
  await h.send(leasingEmail({ from: 'a@example.com' }));
  await h.send(leasingEmail({ from: 'a@example.com', text: 'And is parking included?' }));
  await h.send(leasingEmail({ from: 'b@example.com', text: 'Do you have anything near the river for two people?', subject: 'Looking' }));
  await h.send(portalEmail({ prospect: 'c@example.com' }));
  await h.send(leasingEmail({ from: 'tenant@example.com', text: 'My tap is leaking in unit 5', subject: 'Tap' }));
  await h.drain();

  const numbers = await s3WeeklyNumbers(db, { tenantId: TENANT, from: new Date(Date.now() - 7 * 24 * HOUR), to: new Date(Date.now() + HOUR) });
  assert.deepEqual(numbers.inquiries, { direct: 4, portal: 1 });
  assert.equal(numbers.newLeads, 3);
  assert.equal(numbers.replies, 3);
  assert.equal(numbers.repliesWithin2Min, 3);
  assert.equal(numbers.repliesWithFacts, 2);
  assert.deepEqual(numbers.withoutFactsWhy, { none: 1 });
  assert.equal(numbers.attachedToExisting, 1);
  assert.equal(numbers.redirects, 1);
  assert.equal(numbers.reviewOpenNow, 1);
  const text = renderS3Weekly(numbers);
  assert.match(text, /^S3 leasing/);
  assert.match(text, /Replies within 2 minutes\s+3 \(100\.0%\)/);
  assert.match(text, /SIMULATION: moved by the owner, not by a market/);

  const metrics = await s3Metrics(db, TENANT);
  assert.equal(metrics.s3_review_open, 1);
  assert.equal(metrics.s3_ack_with_facts_ratio, 0.667);
  assert.deepEqual(metrics.s3_leads_total, { new: 3 });
});

test('retention: after 90 days the email text and the copied values are emptied; leads, checks, replies and facts stay', async () => {
  await importListings(db, { tenantId: TENANT, csv: LISTINGS_CSV, apply: true, actor: 'test' });
  const h = s3Harness(db, s3TestConfig(TENANT), new FakeLlmProvider([extractionJson({ listing_codes_as_written: ['HV-4B'], contact_name_as_written: 'Jordan Lee' })]));
  await h.send(leasingEmail());
  await h.drain();
  const at89 = await applyS3Retention(db, { apply: true, now: new Date(Date.now() + 89 * 24 * HOUR) });
  assert.deepEqual(at89, { inquiriesCleared: 0, extractionsCleared: 0 });
  const dry = await applyS3Retention(db, { apply: false, now: new Date(Date.now() + 91 * 24 * HOUR) });
  assert.deepEqual(dry, { inquiriesCleared: 1, extractionsCleared: 1 });
  await applyS3Retention(db, { apply: true, now: new Date(Date.now() + 91 * 24 * HOUR) });
  const inquiry = await db.query<{ subject: string | null; body_text: string | null; contact_name_as_written: string | null; listing_snapshot: unknown; status: string }>(
    'SELECT subject, body_text, contact_name_as_written, listing_snapshot, status FROM s3_inquiries WHERE tenant_id = $1',
    [TENANT],
  );
  assert.deepEqual({ ...inquiry[0], listing_snapshot: Boolean(inquiry[0]!.listing_snapshot) }, { subject: null, body_text: null, contact_name_as_written: null, listing_snapshot: true, status: 'attached' });
  const extraction = await db.query<{ raw_output: unknown; validated_output: unknown }>('SELECT raw_output, validated_output FROM s3_extractions WHERE tenant_id = $1', [TENANT]);
  assert.deepEqual(extraction[0], { raw_output: null, validated_output: null });
  const event = await db.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM events WHERE tenant_id = $1 AND type = 'leasing.inquiry.received'`, [TENANT]);
  assert.ok(!('text' in event[0]!.payload) && !('subject' in event[0]!.payload));
  for (const table of ['s3_leads', 's3_inquiry_checks', 's3_notifications', 's3_lead_events']) {
    assert.ok((await db.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [TENANT])).length > 0, table);
  }
});

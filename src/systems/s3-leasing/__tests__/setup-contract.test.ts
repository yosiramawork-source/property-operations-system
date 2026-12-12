import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { eraseTenant } from '../../../platform/state/erasure.ts';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';
import { loadS3Config, parseS3Config, s3ConfigProblems } from '../domain/config.ts';
import { contractProblems, PROPERTY_CONTRACT_COLUMNS, readProperties } from '../state/property-lookup.ts';
import { enableS3 } from '../state/tenant-setup.ts';
import { PORTAL, S1_ADDRESS, S3_ADDRESS, addUnits, seedS3 } from './harness.ts';

const TENANT = 'tnt_s3setup';
let db: Db;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
});
afterEach(async () => {
  await db.close();
});

const S3_TABLES = [
  's3_reference_counters', 's3_listing_imports', 's3_listings', 's3_leads', 's3_inquiries',
  's3_extractions', 's3_inquiry_checks', 's3_notifications', 's3_lead_events',
];

test('migration: every S3 table exists, each with a tenant_id', async () => {
  const rows = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id' AND table_name LIKE 's3\\_%'`,
  );
  assert.deepEqual(rows.map((r) => r.table_name).sort(), [...S3_TABLES].sort());
});

test('contract: s1_property_lookup_v1 has the columns and types S3 reads, and shows one tenant only', async () => {
  assert.deepEqual(await contractProblems(db), []);
  const columns = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 's1_property_lookup_v1'`,
  );
  assert.deepEqual(columns.map((c) => c.column_name).sort(), Object.keys(PROPERTY_CONTRACT_COLUMNS).sort());
  await seedTenant(db, { id: TENANT });
  await seedTenant(db, { id: 'tnt_other', inboundAddresses: ['m@other.example'] });
  await addUnits(db, TENANT);
  await addUnits(db, 'tnt_other', [{ label: 'Elsewhere Tower', unit: '1', aliases: [], address: '1 Other St', city: 'Perth' }]);
  const mine = await readProperties(db, TENANT);
  assert.equal(mine.length, 6);
  assert.ok(mine.every((p) => p.label !== 'Elsewhere Tower'));
  assert.deepEqual(mine.find((p) => p.unit_reference === '4B')?.aliases, ['HVA', 'Harbour View']);
});

test('setup: s3:enable needs S1, points the redirect at S1, refuses S1\'s address, and changes nothing the second time', async () => {
  await assert.rejects(
    enableS3(db, { tenantId: 'tnt_none', inboundAddresses: [S3_ADDRESS], emergencyPhone: '+1 555 0100', actor: 't' }),
    /S1 is not active/,
  );
  await seedTenant(db, { id: TENANT });
  await assert.rejects(
    enableS3(db, { tenantId: TENANT, inboundAddresses: [S1_ADDRESS], emergencyPhone: '+1 555 0100', actor: 't' }),
    /already in use/,
  );
  const first = await enableS3(db, { tenantId: TENANT, inboundAddresses: [S3_ADDRESS], emergencyPhone: '+1 555 0100', actor: 't' });
  assert.deepEqual(first, { result: 'created', maintenanceRedirectAddress: S1_ADDRESS });
  const before = await db.query(`SELECT config, status FROM tenant_systems WHERE tenant_id = $1 AND system_key = 's3-leasing'`, [TENANT]);
  const again = await enableS3(db, { tenantId: TENANT, inboundAddresses: [S3_ADDRESS], emergencyPhone: '+1 555 0100', actor: 't' });
  assert.equal(again.result, 'exists');
  const after = await db.query(`SELECT config, status FROM tenant_systems WHERE tenant_id = $1 AND system_key = 's3-leasing'`, [TENANT]);
  assert.deepEqual(after, before, 'running it twice changes nothing');

  const config = await loadS3Config(db, TENANT);
  assert.equal(config.maintenanceRedirectAddress, S1_ADDRESS);
  assert.equal(config.listingStaleDays, 7);
  assert.equal(config.kindConfidenceMin, 0.8);
  assert.equal(config.ackMinIntervalHours, 24);
  assert.ok(config.maintenanceKeywords.includes('leak'));
  assert.ok(!config.maintenanceKeywords.includes('repair'));

  const portal = await enableS3(db, { tenantId: TENANT, inboundAddresses: [S3_ADDRESS], emergencyPhone: '+1 555 0100', portalSenders: [{ key: 'sim_portal', address: PORTAL }], actor: 't' });
  assert.equal(portal.result, 'portal_added');
  assert.deepEqual((await loadS3Config(db, TENANT)).portalSenders, [{ key: 'sim_portal', address: PORTAL }]);
  const audit = await db.query<{ action: string }>(`SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 's3.%' ORDER BY created_at`, [TENANT]);
  assert.deepEqual(audit.map((a) => a.action), ['s3.enabled', 's3.config_changed']);
});

test('config: missing redirect address or emergency phone is invalid (alert s3_config_invalid), never a silent default', () => {
  assert.deepEqual(s3ConfigProblems({ inbound_addresses: [S3_ADDRESS], maintenance_redirect_address: S1_ADDRESS, emergency_phone: '+1 555 0100' }), []);
  const problems = s3ConfigProblems({ inbound_addresses: [S3_ADDRESS] });
  assert.ok(problems.some((p) => p.startsWith('maintenance_redirect_address')));
  assert.ok(problems.some((p) => p.startsWith('emergency_phone')));
  assert.throws(() => parseS3Config({ inbound_addresses: [S3_ADDRESS], maintenance_redirect_address: S1_ADDRESS, emergency_phone: '1', listing_code_pattern: '([' }), /invalid s3-leasing config/);
});

async function lead(tenantId: string, values: Record<string, unknown> = {}): Promise<string> {
  const id = newId('s3lead');
  const row = { id, tenant_id: tenantId, reference_code: `LD-2026-${id.slice(-4)}`, contact_email: 'a@example.com', contact_email_normalized: 'a@example.com', first_channel: 'direct', first_inquiry_at: new Date(), last_inquiry_at: new Date(), ...values };
  const columns = Object.keys(row);
  await db.query(`INSERT INTO s3_leads (${columns.join(',')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
  return id;
}

async function inquiry(tenantId: string, values: Record<string, unknown> = {}): Promise<string> {
  const runId = newId('run');
  await db.query(`INSERT INTO workflow_runs (id, tenant_id, system_key, status) VALUES ($1,$2,'s3-leasing','RECEIVED')`, [runId, tenantId]);
  const id = newId('s3inq');
  const row = { id, tenant_id: tenantId, run_id: runId, source_external_id: `${id}#leasing`, channel: 'direct', from_address: 'a@example.com', received_at: new Date(), ...values };
  const columns = Object.keys(row);
  await db.query(`INSERT INTO s3_inquiries (${columns.join(',')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
  return id;
}

test('constraints: the database refuses what code alone could let slip', async () => {
  const ids = await seedS3(db, TENANT);
  await lead(TENANT);
  await assert.rejects(lead(TENANT), /s3_leads_one_open_per_contact/, 'two open leads for one address');
  await lead(TENANT, { status: 'won', first_contact_at: new Date(), closed_at: new Date() }); // a closed one is allowed
  await assert.rejects(lead(TENANT, { contact_email_normalized: 'b@example.com', status: 'lost', first_contact_at: new Date(), closed_at: new Date() }), /s3_leads_lost_has_reason/);
  await assert.rejects(
    lead(TENANT, { contact_email_normalized: 'c@example.com', status: 'lost', lost_reason: 'duplicate', lost_note: 'dup', first_contact_at: new Date(), closed_at: new Date() }),
    /s3_leads_duplicate_has_original/,
  );
  await assert.rejects(lead(TENANT, { contact_email_normalized: 'd@example.com', status: 'contacted' }), /s3_leads_contacted_at/);
  await assert.rejects(inquiry(TENANT, { status: 'attached' }), /s3_inquiries_attached_has_lead/);
  await assert.rejects(inquiry(TENANT, { status: 'not_a_lead' }), /s3_inquiries_not_a_lead_reason/);
  await assert.rejects(inquiry(TENANT, { listing_match: 'matched' }), /s3_inquiries_matched_has_listing/);

  const importId = newId('s3imp');
  await db.query(
    `INSERT INTO s3_listing_imports (id, tenant_id, actor, file_sha256, rows_total, rows_valid, rows_rejected, listed_count, unlisted_count, unchanged_count, applied_at)
     VALUES ($1,$2,'t','x',1,1,0,1,0,0,now())`,
    [importId, TENANT],
  );
  const listing = (code: string) =>
    db.query(
      `INSERT INTO s3_listings (id, tenant_id, listing_code, property_id, unit_reference, property_snapshot, rent_minor, currency, available_from, status, last_import_id, listed_at)
       VALUES ($1,$2,$3,$4,'4B','{}',245000,'USD','2027-01-15','listed',$5,now())`,
      [newId('s3lst'), TENANT, code, ids['Harbour View Apartments/4B'], importId],
    );
  await listing('HV-4B');
  await assert.rejects(listing('HV-4X'), /s3_listings_one_listed_per_unit/, 'two listed listings for one unit');

  const inquiryId = await inquiry(TENANT);
  await assert.rejects(
    db.query(`INSERT INTO s3_notifications (id, tenant_id, inquiry_id, template_key, to_ref, status) VALUES ($1,$2,$3,'lead_ack_general','a@example.com','queued')`, [newId('s3ntf'), TENANT, inquiryId]),
    /s3_notifications_lead_reply_has_lead/,
  );
  await db.query(`INSERT INTO s3_notifications (id, tenant_id, inquiry_id, template_key, to_ref, status) VALUES ($1,$2,$3,'maintenance_redirect','a@example.com','queued')`, [newId('s3ntf'), TENANT, inquiryId]);
});

test('erasure: deleting a tenant counts and removes its S3 rows, and leaves other tenants alone', async () => {
  await seedS3(db, TENANT);
  await seedS3(db, 'tnt_s3other', { s1Address: 'm@other.example', s3Address: 'm+leasing@other.example' });
  const leadId = await lead(TENANT);
  const inquiryId = await inquiry(TENANT, { lead_id: leadId, status: 'attached' });
  await db.query(`INSERT INTO s3_lead_events (id, tenant_id, lead_id, inquiry_id, event_type, actor_type) VALUES ($1,$2,$3,$4,'lead_created','system')`, [newId('s3evt'), TENANT, leadId, inquiryId]);
  await db.query(`INSERT INTO s3_notifications (id, tenant_id, inquiry_id, lead_id, template_key, to_ref, status) VALUES ($1,$2,$3,$4,'lead_ack_general','a@example.com','sent')`, [newId('s3ntf'), TENANT, inquiryId, leadId]);
  await lead('tnt_s3other');

  const dry = await eraseTenant(db, { tenantId: TENANT, actor: 'ops', attachmentDir: 'tmp/none', confirm: TENANT, apply: false });
  assert.equal(dry.counts.s3_leads, 1);
  assert.equal(dry.counts.s3_inquiries, 1);
  assert.equal(dry.counts.s3_notifications, 1);
  assert.equal(dry.counts.s3_lead_events, 1);
  await eraseTenant(db, { tenantId: TENANT, actor: 'ops', attachmentDir: 'tmp/none', confirm: TENANT, apply: true });
  for (const table of S3_TABLES) {
    const rows = await db.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [TENANT]);
    assert.equal(rows.length, 0, table);
  }
  assert.equal((await db.query(`SELECT 1 FROM s3_leads WHERE tenant_id = 'tnt_s3other'`)).length, 1);
});

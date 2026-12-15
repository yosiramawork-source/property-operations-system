import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { issueToken } from '../../../platform/http/auth.ts';
import { createServer } from '../../../platform/http/server.ts';
import type { LlmRequest } from '../../../platform/llm/types.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { registerHttpOf } from '../../../platform/system-module.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { SYSTEMS } from '../../registry.ts';
import { importListings } from '../state/listing-import.ts';
import { LISTINGS_CSV, extractionJson, leasingEmail, s3Harness, s3TestConfig, seedS3, type S3Harness } from './harness.ts';

const TENANT = 'tnt_s3ui';
let db: Db;
let server: Server;
let baseUrl: string;
let h: S3Harness;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedS3(db, TENANT);
  await importListings(db, { tenantId: TENANT, csv: LISTINGS_CSV, apply: true, actor: 'test' });
  const config = s3TestConfig(TENANT);
  h = s3Harness(db, config, new FakeLlmProvider((request: LlmRequest) =>
    extractionJson(request.user.includes('not sure') ? { confidence: { inquiry_kind: 0.4 } } : { listing_codes_as_written: request.user.includes('HV-4B') ? ['HV-4B'] : [] }),
  ));
  const app = createServer({ db, config }, registerHttpOf(SYSTEMS));
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

async function token(role: 'coordinator' | 'property_manager' = 'coordinator'): Promise<string> {
  return (await issueToken(db, { tenantId: TENANT, label: role === 'coordinator' ? 'Andi' : 'Pat', role })).token;
}

async function login(role: 'coordinator' | 'property_manager' = 'coordinator'): Promise<string> {
  const response = await fetch(`${baseUrl}/ui/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: baseUrl },
    body: new URLSearchParams({ token: await token(role) }).toString(),
  });
  return response.headers.get('set-cookie')!.split(';')[0]!;
}

function post(path: string, cookie: string, form: Record<string, string> = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: baseUrl, cookie },
    body: new URLSearchParams(form).toString(),
  });
}

async function oneLead(): Promise<{ id: string; code: string }> {
  await h.send(leasingEmail({ subject: '<script>alert(1)</script> HV-4B?', fromName: '<b>Mallory</b>', from: 'mallory@example.com' }));
  await h.drain();
  const rows = await db.query<{ id: string; reference_code: string }>('SELECT id, reference_code FROM s3_leads WHERE tenant_id = $1', [TENANT]);
  return { id: rows[0]!.id, code: rows[0]!.reference_code };
}

test('pages: the lead list and detail are escaped; Leasing is in the navigation', async () => {
  const lead = await oneLead();
  const cookie = await login();
  const list = await (await fetch(`${baseUrl}/ui/leads`, { headers: { cookie } })).text();
  assert.match(list, /<a href="\/ui\/leads">Leasing<\/a>/);
  assert.match(list, new RegExp(lead.code));
  const detail = await (await fetch(`${baseUrl}/ui/leads/${lead.id}`, { headers: { cookie } })).text();
  assert.doesNotMatch(detail, /<script>alert/);
  assert.match(detail, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(detail, /Rent: USD|lead_ack_listing/);
});

test('status: only forward; lost needs a reason and a note; duplicate names another lead; first contact is stamped once', async () => {
  const lead = await oneLead();
  await h.send(leasingEmail({ from: 'other@example.com' }));
  await h.drain();
  const cookie = await login();
  const back = async (status: string, extra: Record<string, string> = {}) => post(`/ui/leads/${lead.id}/status`, cookie, { status, ...extra });

  assert.equal((await back('viewing_scheduled')).status, 303);
  const after = await db.query<{ status: string; first_contact_at: Date | null }>('SELECT status, first_contact_at FROM s3_leads WHERE id = $1', [lead.id]);
  assert.equal(after[0]!.status, 'viewing_scheduled');
  assert.ok(after[0]!.first_contact_at, 'leaving new stamps first contact');

  const backwards = await back('contacted');
  assert.equal(backwards.status, 409);
  assert.match(await backwards.text(), /only move forward/);
  assert.equal((await back('lost')).status, 400);
  assert.equal((await back('lost', { lost_reason: 'chose_other' })).status, 400, 'a note is required');
  assert.equal((await back('lost', { lost_reason: 'duplicate', note: 'same person' })).status, 400, 'a duplicate names the other lead');
  const other = await db.query<{ reference_code: string }>(`SELECT reference_code FROM s3_leads WHERE tenant_id = $1 AND id <> $2`, [TENANT, lead.id]);
  assert.equal((await back('lost', { lost_reason: 'duplicate', note: 'same person', duplicate_of: other[0]!.reference_code })).status, 303);
  const lost = await db.query<{ status: string; lost_reason: string; duplicate_of: string; closed_at: Date | null }>('SELECT status, lost_reason, duplicate_of, closed_at FROM s3_leads WHERE id = $1', [lead.id]);
  assert.equal(lost[0]!.status, 'lost');
  assert.ok(lost[0]!.closed_at);
  assert.equal((await back('won')).status, 409, 'a closed lead stays closed');
  const events = await db.query<{ reason: string; actor_id: string }>(`SELECT reason, actor_id FROM s3_lead_events WHERE lead_id = $1 AND event_type = 'status_changed' ORDER BY created_at`, [lead.id]);
  assert.deepEqual(events.map((e) => e.reason), ['new->viewing_scheduled', 'viewing_scheduled->lost']);
});

test('property_manager can read but not decide or change (403), on the pages and the JSON API alike', async () => {
  const lead = await oneLead();
  await h.send(leasingEmail({ from: 'unsure@example.com', text: 'I am not sure what I want, just a question about the area.' }));
  await h.drain();
  const inquiry = await db.query<{ id: string }>(`SELECT id FROM s3_inquiries WHERE tenant_id = $1 AND status = 'needs_review'`, [TENANT]);
  const cookie = await login('property_manager');
  assert.equal((await fetch(`${baseUrl}/ui/leads`, { headers: { cookie } })).status, 200);
  assert.equal((await post(`/ui/leads/${lead.id}/status`, cookie, { status: 'contacted' })).status, 403);
  assert.equal((await post(`/ui/leads/${lead.id}/notes`, cookie, { note: 'called' })).status, 403);
  assert.equal((await post(`/ui/leads/inquiries/${inquiry[0]!.id}/decision`, cookie, { decision: 'approve' })).status, 403);
  const api = await fetch(`${baseUrl}/internal/leasing/leads/${lead.id}/status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await token('property_manager')}` },
    body: JSON.stringify({ status: 'contacted' }),
  });
  assert.equal(api.status, 403);
});

test('review queue: the decision forms and the JSON API use the same action; a reply address not in the email is refused', async () => {
  await h.send(leasingEmail({ from: 'unsure@example.com', text: 'I am not sure what I want; my partner is at partner@example.com.' }));
  await h.send(leasingEmail({ from: 'unsure2@example.com', text: 'I am not sure: is anything free at Riverside?' }));
  await h.drain();
  const pending = await db.query<{ id: string }>(`SELECT id FROM s3_inquiries WHERE tenant_id = $1 AND status = 'needs_review' ORDER BY received_at`, [TENANT]);
  assert.equal(pending.length, 2);
  const cookie = await login();
  const page = await (await fetch(`${baseUrl}/ui/leads/inquiries/${pending[0]!.id}`, { headers: { cookie } })).text();
  assert.match(page, /<option value="partner@example.com">/, 'addresses written in the email are offered');
  const bad = await post(`/ui/leads/inquiries/${pending[0]!.id}/decision`, cookie, { decision: 'edit', reply_address: 'stranger@example.com' });
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /must be written in this email/);
  assert.equal((await post(`/ui/leads/inquiries/${pending[0]!.id}/decision`, cookie, { decision: 'edit', reply_address: 'partner@example.com' })).status, 303);

  const api = await fetch(`${baseUrl}/internal/leasing/inquiries/${pending[1]!.id}/decision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ decision: 'reject', payload: { reason_code: 'other' } }),
  });
  assert.equal(api.status, 400, 'a rejection needs a note');
  const ok = await fetch(`${baseUrl}/internal/leasing/inquiries/${pending[1]!.id}/decision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await token()}` },
    body: JSON.stringify({ decision: 'reject', payload: { reason_code: 'other', note: 'just browsing' } }),
  });
  assert.equal(ok.status, 200);
  await h.drain();
  const statuses = await db.query<{ status: string }>(`SELECT status FROM s3_inquiries WHERE tenant_id = $1 ORDER BY received_at`, [TENANT]);
  assert.deepEqual(statuses.map((s) => s.status), ['attached', 'not_a_lead']);
  assert.deepEqual(h.mail.sent.map((m) => m.to), ['partner@example.com']);
});

test('lead page: the timeline starts with the email and gives S3\'s own reason for the review, also for older rows', async () => {
  await h.send(leasingEmail({ from: 'unsure@example.com', text: 'I am not sure what I want. Jordan' }));
  await h.drain();
  const [opened] = await db.query<{ reason: string; payload: { reasons: string[]; platform_reason: string } }>(`SELECT reason, payload FROM s3_lead_events WHERE event_type = 'review_opened'`);
  assert.deepEqual(opened!.payload.reasons, ['low_kind_confidence']);
  assert.equal(opened!.reason, 'low_kind_confidence', 'not the platform reason');
  assert.equal(opened!.payload.platform_reason, 'low_confidence');

  const [inquiry] = await db.query<{ id: string }>('SELECT id FROM s3_inquiries WHERE tenant_id = $1', [TENANT]);
  const cookie = await login();
  assert.equal((await post(`/ui/leads/inquiries/${inquiry!.id}/decision`, cookie, { decision: 'approve' })).status, 303);
  await h.drain();
  const [lead] = await db.query<{ id: string }>('SELECT id FROM s3_leads WHERE tenant_id = $1', [TENANT]);
  // How a row from before 15 December 2026 looks.
  await db.query(`UPDATE s3_lead_events SET reason = 'low_confidence' WHERE event_type = 'review_opened'`);
  const page = await (await fetch(`${baseUrl}/ui/leads/${lead!.id}`, { headers: { cookie } })).text();
  const timeline = page.slice(page.indexOf('<h2>Timeline</h2>'));
  assert.match(timeline, /<td>review_opened<\/td><td>system<\/td><td>low_kind_confidence<\/td>/);
  assert.ok(timeline.indexOf('<td>received</td>') !== -1 && timeline.indexOf('<td>received</td>') < timeline.indexOf('<td>review_opened</td>'));
  assert.ok(timeline.indexOf('<td>review_opened</td>') < timeline.indexOf('<td>lead_created</td>'));
});

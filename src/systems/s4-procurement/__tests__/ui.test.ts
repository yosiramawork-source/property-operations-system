import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { issueToken } from '../../../platform/http/auth.ts';
import { createServer } from '../../../platform/http/server.ts';
import { registerHttpOf } from '../../../platform/system-module.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { SYSTEMS } from '../../registry.ts';
import { currentListVersion } from '../state/orders.ts';
import { BUDI, SPARK, copyingModel, flow, quoteText, vendorEmail, type Flow } from './flow.ts';
import { addOpenWorkOrder, s4TestConfig, seedS4 } from './harness.ts';

const TENANT = 'tnt_s4ui';
let db: Db;
let server: Server;
let baseUrl: string;
let h: Flow;
let propertyId: string | null;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  ({ propertyId } = await seedS4(db, TENANT, { fromAlias: true }));
  const config = s4TestConfig(TENANT);
  h = flow(db, TENANT, copyingModel());
  const app = createServer({ db, config }, registerHttpOf(SYSTEMS));
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

type Role = 'coordinator' | 'property_manager';

async function token(role: Role = 'coordinator'): Promise<string> {
  return (await issueToken(db, { tenantId: TENANT, label: role === 'coordinator' ? 'Sari' : 'Pat', role })).token;
}

async function login(role: Role = 'coordinator'): Promise<string> {
  const response = await fetch(`${baseUrl}/ui/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: baseUrl },
    body: new URLSearchParams({ token: await token(role) }).toString(),
  });
  return response.headers.get('set-cookie')!.split(';')[0]!;
}

function post(path: string, cookie: string, form: Record<string, string | string[]> = {}): Promise<Response> {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(form)) for (const one of Array.isArray(value) ? value : [value]) params.append(name, one);
  return fetch(`${baseUrl}${path}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: baseUrl, cookie }, body: params.toString() });
}

async function api(path: string, body: unknown, role: Role = 'coordinator'): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await token(role)}` }, body: JSON.stringify(body) });
}

const get = async (path: string, cookie: string): Promise<string> => (await fetch(`${baseUrl}${path}`, { headers: { cookie } })).text();

/** A draft made through the form, as staff would. */
async function draftThroughForm(cookie: string): Promise<{ rfqId: string; workOrderId: string }> {
  const { workOrderId } = await addOpenWorkOrder(db, TENANT, { propertyId });
  const vendors = await db.query<{ vendor_id: string; name: string }>('SELECT vendor_id, name FROM s2_vendor_lookup_v1 WHERE tenant_id = $1', [TENANT]);
  const id = (name: string) => vendors.find((v) => v.name === name)!.vendor_id;
  const created = await post('/ui/procurement/rfqs', cookie, {
    work_order_id: workOrderId,
    scope: 'Replace the kitchen mixer tap cartridge; the tap drips under the sink.',
    vendor: [`${id('Budi Plumbing Services')}|${BUDI}`, `${id('Spark Electrical Pty Ltd')}|${SPARK}`],
  });
  assert.equal(created.status, 303, await created.text());
  const rfqId = created.headers.get('location')!.match(/rfqs\/([^?]+)/)![1]!;
  return { rfqId, workOrderId };
}

test('pages: Procurement is in the navigation; the draft preview is exactly the email the vendor receives (AC-8)', async () => {
  const cookie = await login();
  const { rfqId } = await draftThroughForm(cookie);
  const list = await get('/ui/procurement', cookie);
  assert.match(list, /<a href="\/ui\/procurement">Procurement<\/a>/);
  const draft = await get(`/ui/procurement/rfqs/${rfqId}`, cookie);
  assert.match(draft, /exactly as each vendor will receive them/);
  assert.equal((await post(`/ui/procurement/rfqs/${rfqId}/send`, cookie, { deadline_hours: '72' })).status, 303);
  await h.drain();
  assert.equal(h.mail.sent.length, 2);
  // The preview used "now + 72 h"; the sent email used the real deadline. Everything else is the same text.
  const withoutDeadline = (text: string) => text.replace(/^.*(deadline|before).*$/gim, '');
  for (const mail of h.mail.sent) {
    const escaped = withoutDeadline(mail.text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    for (const line of escaped.split('\n').filter((l) => l.trim() !== '')) assert.ok(draft.includes(line), `the preview shows: ${line}`);
  }
});

test('pages: everything a vendor wrote is escaped; prices that cannot be compared say why', async () => {
  const cookie = await login();
  const { rfqId } = await draftThroughForm(cookie);
  await post(`/ui/procurement/rfqs/${rfqId}/send`, cookie, { deadline_hours: '72' });
  await h.drain();
  const invites = await db.query<{ vendor_email: string; provider_message_id: string }>(
    `SELECT v.vendor_email, n.provider_message_id FROM s4_rfq_vendors v JOIN s4_notifications n ON n.rfq_vendor_id = v.id AND n.template_key = 'rfq_invite' WHERE v.rfq_id = $1`,
    [rfqId],
  );
  const thread = (email: string) => `<${invites.find((i) => i.vendor_email === email)!.provider_message_id}>`;
  await h.send(vendorEmail({ from: BUDI, inReplyTo: thread(BUDI), subject: '<script>alert(1)</script> quote', text: `${quoteText('450.00')}\n<img src=x onerror=alert(2)>` }));
  await h.send(vendorEmail({ from: SPARK, inReplyTo: thread(SPARK), text: 'Our price is USD 450.00 excluding GST.' }));
  await h.drain();
  const detail = await get(`/ui/procurement/rfqs/${rfqId}`, cookie);
  assert.doesNotMatch(detail, /<script>alert|<img src=x/);
  assert.match(detail, /Prices cannot be compared directly<\/strong>: .*tax_not_comparable|Prices cannot be compared directly<\/strong>: .*fewer_than_two/);
  const [message] = await db.query<{ id: string }>(`SELECT id FROM s4_messages WHERE tenant_id = $1 AND subject LIKE '%script%'`, [TENANT]);
  const page = await get(`/ui/procurement/messages/${message!.id}`, cookie);
  assert.doesNotMatch(page, /<script>alert|<img src=x/);
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('property_manager reads every page but every action is refused, on the form and on the API', async () => {
  const coordinator = await login();
  const { rfqId } = await draftThroughForm(coordinator);
  const reader = await login('property_manager');
  assert.match(await get(`/ui/procurement/rfqs/${rfqId}`, reader), /Vendors invited/);
  assert.doesNotMatch(await get(`/ui/procurement/rfqs/${rfqId}`, reader), /Send to vendors/, 'no action buttons for a reader');
  assert.equal((await post(`/ui/procurement/rfqs/${rfqId}/send`, reader, { deadline_hours: '72' })).status, 403);
  assert.equal((await api(`/internal/procurement/rfqs/${rfqId}/send`, { deadline_hours: 72 }, 'property_manager')).status, 403);
  assert.equal((await api(`/internal/procurement/rfqs/${rfqId}/cancel`, { reason: 'x' }, 'property_manager')).status, 403);
  const [rfq] = await db.query<{ status: string }>('SELECT status FROM s4_rfqs WHERE id = $1', [rfqId]);
  assert.equal(rfq!.status, 'draft');
});

test('the form and the API run the same action: the same refusal, then the same success', async () => {
  const cookie = await login();
  const { rfqId } = await draftThroughForm(cookie);
  await api(`/internal/procurement/rfqs/${rfqId}/send`, { deadline_hours: 72 });
  await h.drain();
  const invites = await db.query<{ vendor_email: string; provider_message_id: string }>(
    `SELECT v.vendor_email, n.provider_message_id FROM s4_rfq_vendors v JOIN s4_notifications n ON n.rfq_vendor_id = v.id AND n.template_key = 'rfq_invite' WHERE v.rfq_id = $1`,
    [rfqId],
  );
  await h.send(vendorEmail({ from: BUDI, inReplyTo: `<${invites.find((i) => i.vendor_email === BUDI)!.provider_message_id}>`, text: quoteText('450.00') }));
  await h.drain();
  const [quote] = await db.query<{ id: string }>(`SELECT id FROM s4_quotes WHERE tenant_id = $1`, [TENANT]);
  const version = await currentListVersion(db, TENANT, rfqId);
  // One quote only: a reason is required, on both doors.
  const form = await post(`/ui/procurement/rfqs/${rfqId}/select`, cookie, { quote_id: quote!.id, amount: '450.00', tax_basis: 'included', list_version: version });
  assert.equal(form.status, 422);
  assert.match(await form.text(), /a written reason is required: .*fewer_than_two_quotes/);
  const json = await api(`/internal/procurement/rfqs/${rfqId}/select`, { quote_id: quote!.id, amount_minor: 45_000, tax_basis: 'included', list_version: version });
  assert.equal(json.status, 422);
  assert.equal(((await json.json()) as { code: string }).code, 'reason_required');
  const stale = await api(`/internal/procurement/rfqs/${rfqId}/select`, { quote_id: quote!.id, amount_minor: 45_000, tax_basis: 'included', list_version: 'old', reason: 'only quote' });
  assert.equal(stale.status, 409);
  const ok = await post(`/ui/procurement/rfqs/${rfqId}/select`, cookie, { quote_id: quote!.id, amount: '450.00', tax_basis: 'included', list_version: version, reason: 'only quote in time' });
  assert.equal(ok.status, 303);
  assert.match(ok.headers.get('location')!, /\/ui\/procurement\/pos\//);
  const poPage = await get(ok.headers.get('location')!.replace(/\?.*$/, ''), cookie);
  assert.match(poPage, /Approve and send/);
  assert.match(poPage, /USD 450\.00/);
});

test('finding 10: a missing S1 view answers 503 contract_broken, on the page and on the API, and recovers by itself', async () => {
  const cookie = await login();
  const { workOrderId } = await addOpenWorkOrder(db, TENANT, { propertyId });
  await db.query('ALTER VIEW s1_work_order_lookup_v2 RENAME TO s1_work_order_lookup_v2_hidden');
  try {
    const answer = await api('/internal/procurement/rfqs', { work_order_id: workOrderId, scope: 'Replace the kitchen mixer tap cartridge.', vendors: [{ vendor_id: 'x', email: BUDI }] });
    const body = (await answer.json()) as { code: string; error: string };
    assert.equal(answer.status, 503, JSON.stringify(body));
    assert.equal(body.code, 'contract_broken');
    assert.match(body.error, /contract s1_work_order_lookup_v2 is broken/);
    const page = await fetch(`${baseUrl}/ui/procurement/new`, { headers: { cookie } });
    assert.equal(page.status, 503);
    assert.match(await page.text(), /Temporarily unavailable/);
  } finally {
    await db.query('ALTER VIEW s1_work_order_lookup_v2_hidden RENAME TO s1_work_order_lookup_v2');
  }
  assert.equal((await fetch(`${baseUrl}/ui/procurement/new`, { headers: { cookie } })).status, 200);
});

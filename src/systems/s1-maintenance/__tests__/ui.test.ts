import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import type { Db } from '../../../platform/state/db.ts';
import { createServer } from '../../../platform/http/server.ts';
import { issueToken } from '../../../platform/http/auth.ts';
import { registerS1Routes } from '../http/routes.ts';
import { registerS1Ui } from '../http/ui.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { extractionJson, harness, loadEmail, seedProperty, testConfig, type Harness } from './harness.ts';

const TENANT = 'tnt_ui';
let db: Db;
let server: Server;
let baseUrl: string;
let origin: string;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedProperty(db, TENANT, { id: 's1prp_1', label: 'Harbour View Apartments', unit: '4B', address: '12 Harbour Street' });

  const config = { ...testConfig(), tenantId: TENANT };
  const app = createServer({ db, config }, (instance, deps) => {
    registerS1Routes(instance, deps);
    registerS1Ui(instance, deps);
  });
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  origin = baseUrl;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

/** Low category confidence sends the request to a person (design §6). */
function needsHumanHarness(text?: { subject?: string; description?: string }): Harness {
  const config = { ...testConfig(), tenantId: TENANT };
  return harness(db, config, {
    llm: new FakeLlmProvider([
      extractionJson({
        confidence: { issue_category: 0.4, property_reference: 0.96 },
        ...(text?.description ? { description_normalized: text.description } : {}),
      }),
    ]),
  });
}

async function ingestOne(h: Harness, edit?: (email: Awaited<ReturnType<typeof loadEmail>>) => void): Promise<string> {
  const email = await loadEmail('01-plain.eml');
  edit?.(email);
  await ingestEmail({ db, config: h.config }, email);
  await h.drain();
  const rows = await db.query<{ id: string }>('SELECT id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  return rows[0]!.id;
}

async function login(role: 'coordinator' | 'property_manager' = 'coordinator', label = 'Andi'): Promise<string> {
  const { token } = await issueToken(db, { tenantId: TENANT, label, role });
  const response = await fetch(`${baseUrl}/ui/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
    body: new URLSearchParams({ token }),
  });
  assert.equal(response.status, 303);
  const cookie = response.headers.get('set-cookie') ?? '';
  return cookie.split(';')[0]!;
}

function get(path: string, cookie: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { headers: { cookie }, redirect: 'manual' });
}

function post(path: string, cookie: string, form: Record<string, string>, from: string | null = origin): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...(from ? { origin: from } : {}) },
    body: new URLSearchParams(form),
  });
}

test('ui: without a session every page sends you to sign in', async () => {
  const response = await fetch(`${baseUrl}/ui`, { redirect: 'manual' });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/ui/login');
  const page = await fetch(`${baseUrl}/ui/login`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Operator token/);
});

test('ui: a valid personal token signs in with a locked-down cookie; bad and shared tokens do not', async () => {
  const { token } = await issueToken(db, { tenantId: TENANT, label: 'Andi', role: 'coordinator' });
  const ok = await fetch(`${baseUrl}/ui/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
    body: new URLSearchParams({ token }),
  });
  assert.equal(ok.status, 303);
  const cookie = ok.headers.get('set-cookie') ?? '';
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/ui']) assert.ok(cookie.includes(attribute), attribute);

  for (const bad of ['nope', 'test-token']) {
    const refused = await fetch(`${baseUrl}/ui/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: new URLSearchParams({ token: bad }),
    });
    assert.equal(refused.status, 401, `token ${bad}`);
    assert.equal(refused.headers.get('set-cookie'), null);
  }
});

test('ui: the session cookie never opens the JSON API', async () => {
  const cookie = await login();
  const response = await fetch(`${baseUrl}/internal/requests`, { headers: { cookie } });
  assert.equal(response.status, 401);
});

test('ui: the full path from queue to closed works through the pages, with the operator on record', async () => {
  const h = needsHumanHarness();
  const requestId = await ingestOne(h);
  const cookie = await login('coordinator', 'Andi');

  // 1. The queue shows the task waiting for a person.
  const queue = await get('/ui', cookie);
  assert.equal(queue.status, 200);
  const queueHtml = await queue.text();
  assert.match(queueHtml, /Needs a decision \(1\)/);
  assert.match(queueHtml, /low_confidence/);
  const task = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE tenant_id = $1', [TENANT]);

  // 2. Approve from the detail page.
  const detail = await get(`/ui/requests/${requestId}`, cookie);
  assert.match(await detail.text(), new RegExp(`action="/ui/hitl/${task[0]!.id}/decision"`));
  const decided = await post(`/ui/hitl/${task[0]!.id}/decision`, cookie, { decision: 'approve', note: 'checked the photo' });
  assert.equal(decided.status, 303);
  assert.equal(decided.headers.get('location'), `/ui/requests/${requestId}?notice=decided`);
  await h.drain();

  // 3. Assign, then 4. close.
  const assigned = await post(`/ui/requests/${requestId}/assign`, cookie, { assigneeType: 'vendor', assigneeRef: 'Budi Plumbing' });
  assert.equal(assigned.status, 303);
  const closed = await post(`/ui/requests/${requestId}/close`, cookie, { completionNote: 'Washer replaced, no more drip.' });
  assert.equal(closed.status, 303);

  const status = await db.query<{ status: string }>('SELECT status FROM s1_requests WHERE id = $1', [requestId]);
  assert.equal(status[0]!.status, 'closed');
  const decision = await db.query<{ decision: string; decided_by: string; decision_payload: { note?: string } }>(
    'SELECT decision, decided_by, decision_payload FROM hitl_tasks WHERE id = $1',
    [task[0]!.id],
  );
  assert.equal(decision[0]!.decision, 'approve');
  assert.match(decision[0]!.decided_by, /^Andi \(tok_/);
  assert.equal(decision[0]!.decision_payload.note, 'checked the photo');
  const actors = await db.query<{ actor_id: string }>(
    `SELECT DISTINCT actor_id FROM s1_request_events WHERE request_id = $1 AND actor_type = 'human'`,
    [requestId],
  );
  assert.ok(actors.length > 0 && actors.every((row) => /^Andi \(tok_/.test(row.actor_id)));

  const final = await (await get(`/ui/requests/${requestId}?notice=closed`, cookie)).text();
  assert.match(final, /Request closed\./);
  assert.match(final, /Washer replaced, no more drip\./);
});

test('ui: "approve" ignores edit fields; only "edit" applies them', async () => {
  const h = needsHumanHarness();
  const requestId = await ingestOne(h);
  const cookie = await login();
  const task = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE tenant_id = $1', [TENANT]);

  await post(`/ui/hitl/${task[0]!.id}/decision`, cookie, { decision: 'approve', urgency: 'emergency', issue_category: 'pest' });
  await h.drain();
  const row = await db.query<{ urgency: string; issue_category: string }>('SELECT urgency, issue_category FROM s1_requests WHERE id = $1', [requestId]);
  assert.notEqual(row[0]!.urgency, 'emergency');
  assert.equal(row[0]!.issue_category, 'plumbing');
});

test('ui: an invalid action is shown on the page, not reflected through the URL', async () => {
  const h = needsHumanHarness();
  const requestId = await ingestOne(h);
  const cookie = await login();

  const response = await post(`/ui/requests/${requestId}/close`, cookie, { completionNote: 'x' });
  assert.equal(response.status, 400);
  assert.match(await response.text(), /completionNote is required/);

  const spoofed = await (await get(`/ui/requests/${requestId}?notice=<b>SPOOFED-NOTICE</b>&error=SPOOFED-ERROR`, cookie)).text();
  assert.doesNotMatch(spoofed, /SPOOFED-NOTICE|SPOOFED-ERROR/);
});

test('ui: email text is escaped and the pages forbid scripts', async () => {
  const h = needsHumanHarness();
  const requestId = await ingestOne(h, (email) => {
    email.subject = '<script>alert(1)</script> Leaking tap at Harbour View Apartments unit 4B';
    email.text = 'Hi <img src=x onerror=alert(2)> the tap in unit 4B at Harbour View Apartments drips.';
  });
  const cookie = await login();

  const response = await get(`/ui/requests/${requestId}`, cookie);
  const body = await response.text();
  assert.doesNotMatch(body, /<img src=x/);
  assert.match(body, /&lt;img src=x onerror=alert\(2\)&gt;/);
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});

test('ui: a form posted from another site, or with no origin at all, is refused', async () => {
  const h = needsHumanHarness();
  const requestId = await ingestOne(h);
  const cookie = await login();
  const task = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE tenant_id = $1', [TENANT]);

  for (const from of ['https://evil.example', null]) {
    const response = await post(`/ui/hitl/${task[0]!.id}/decision`, cookie, { decision: 'reject' }, from);
    assert.equal(response.status, 403, `origin ${from}`);
  }
  const still = await db.query<{ decision: string | null }>('SELECT decision FROM hitl_tasks WHERE id = $1', [task[0]!.id]);
  assert.equal(still[0]!.decision, null);
  const request = await db.query<{ status: string }>('SELECT status FROM s1_requests WHERE id = $1', [requestId]);
  assert.notEqual(request[0]!.status, 'rejected');
});

test('ui: a property manager can read but every action is refused', async () => {
  const h = needsHumanHarness();
  const requestId = await ingestOne(h);
  const cookie = await login('property_manager', 'Sari');
  const task = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE tenant_id = $1', [TENANT]);

  const detail = await (await get(`/ui/requests/${requestId}`, cookie)).text();
  assert.match(detail, /can view this request but not decide it/);
  assert.doesNotMatch(detail, /action="\/ui\/hitl\//);

  const refused = await post(`/ui/hitl/${task[0]!.id}/decision`, cookie, { decision: 'approve' });
  assert.equal(refused.status, 403);
  const open = await db.query<{ decision: string | null }>('SELECT decision FROM hitl_tasks WHERE id = $1', [task[0]!.id]);
  assert.equal(open[0]!.decision, null);
});

test('ui: a revoked token ends the session; logging out clears the cookie', async () => {
  const cookie = await login('coordinator', 'Andi');
  await db.query(`UPDATE api_tokens SET revoked_at = now() WHERE label = 'Andi'`);
  const after = await get('/ui', cookie);
  assert.equal(after.status, 303);
  assert.equal(after.headers.get('location'), '/ui/login');

  const fresh = await login('coordinator', 'Budi');
  const out = await post('/ui/logout', fresh, {});
  assert.equal(out.status, 303);
  assert.match(out.headers.get('set-cookie') ?? '', /op_session=; Path=\/ui; Max-Age=0/);
});

test('ui: a decision raised by a reply is linked to its request and can be decided there', async () => {
  // Found in the first real-mailbox test: the task belonged to the reply's
  // run, not the request's first run, so the queue showed "no request" and
  // the request page had no decision form.
  const config = { ...testConfig(), tenantId: TENANT };
  const h = harness(db, config, {
    llm: new FakeLlmProvider([
      extractionJson({ property_reference: null, unit_reference: '12A', issue_category: 'hvac',
        description_normalized: 'Air conditioner not cooling since Monday', confidence: { issue_category: 0.9, property_reference: 0 } }),
      extractionJson({ property_reference: 'Harbour View Apartments', unit_reference: '4B', issue_category: 'hvac',
        description_normalized: 'Air conditioner not cooling, unit 4B Harbour View Apartments', confidence: { issue_category: 0.92, property_reference: 0.95 } }),
    ]),
  });
  await ingestEmail({ db, config }, await loadEmail('02-html-only.eml'));
  await h.drain();
  const sent = await db.query<{ provider_message_id: string }>(
    `SELECT provider_message_id FROM s1_notifications WHERE tenant_id = $1 AND template_key = 'needs_info'`,
    [TENANT],
  );
  const reply = await loadEmail('04-reply-quoted.eml');
  reply.inReplyTo = sent[0]!.provider_message_id.replace(/[<>]/g, '');
  reply.references = [reply.inReplyTo];
  reply.text = 'The air conditioner is in unit 4B at Harbour View Apartments.';
  await ingestEmail({ db, config }, reply);
  await h.drain();

  const request = await db.query<{ id: string; run_id: string }>('SELECT id, run_id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  const task = await db.query<{ id: string; run_id: string }>('SELECT id, run_id FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL', [TENANT]);
  assert.equal(task.length, 1);
  assert.notEqual(task[0]!.run_id, request[0]!.run_id, 'the task belongs to the reply run');

  const cookie = await login();
  const queue = await (await get('/ui', cookie)).text();
  assert.match(queue, new RegExp(`<a href="/ui/requests/${request[0]!.id}">MR-`));
  assert.doesNotMatch(queue, /no request/);

  const api = await fetch(`${baseUrl}/internal/hitl`, { headers: { authorization: 'Bearer test-token' } });
  const listed = (await api.json()) as { tasks: { id: string; reference_code: string | null }[] };
  assert.match(listed.tasks[0]!.reference_code ?? '', /^MR-/);

  const detail = await (await get(`/ui/requests/${request[0]!.id}`, cookie)).text();
  assert.match(detail, new RegExp(`action="/ui/hitl/${task[0]!.id}/decision"`));

  const decided = await post(`/ui/hitl/${task[0]!.id}/decision`, cookie, { decision: 'edit', property_id: 's1prp_1', unit_reference: '4B' });
  assert.equal(decided.status, 303);
  assert.equal(decided.headers.get('location'), `/ui/requests/${request[0]!.id}?notice=decided`);
  await h.drain();
  const after = await db.query<{ status: string; property_id: string }>('SELECT status, property_id FROM s1_requests WHERE id = $1', [request[0]!.id]);
  assert.equal(after[0]!.status, 'triage_ready');
  assert.equal(after[0]!.property_id, 's1prp_1');
});

/** The real case from 15 November: a misspelt building and a unit that does not exist. */
async function parkWithoutProperty(): Promise<{ requestId: string; taskId: string }> {
  const config = { ...testConfig(), tenantId: TENANT };
  const h = harness(db, config, {
    llm: new FakeLlmProvider([
      extractionJson({ property_reference: 'harbor view apartement', unit_reference: '48', issue_category: 'pest',
        description_normalized: 'ada tikus di bawah kasur', confidence: { issue_category: 0.9, property_reference: 0.6 } }),
    ]),
  });
  await ingestOne(h, (email) => {
    email.subject = null;
    email.text = 'ada tikus di bawah kasur. harbor view apartement unit 48';
  });
  const request = await db.query<{ id: string; property_id: string | null }>('SELECT id, property_id FROM s1_requests WHERE tenant_id = $1', [TENANT]);
  assert.equal(request[0]!.property_id, null);
  const task = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE tenant_id = $1 AND decision IS NULL', [TENANT]);
  assert.equal(task.length, 1);
  return { requestId: request[0]!.id, taskId: task[0]!.id };
}

test('ui: approving or editing without choosing a property is refused on the page; choosing one works', async () => {
  const { requestId, taskId } = await parkWithoutProperty();
  const cookie = await login();

  const forms: Record<string, string>[] = [
    { decision: 'approve' },
    // What was sent on 15 November: category and urgency changed, no property.
    { decision: 'edit', issue_category: 'other', urgency: 'urgent', unit_reference: '4b' },
  ];
  for (const form of forms) {
    const refused = await post(`/ui/hitl/${taskId}/decision`, cookie, form);
    assert.equal(refused.status, 400, form.decision);
    assert.match(await refused.text(), /choose a property first/);
  }
  const open = await db.query<{ decision: string | null }>('SELECT decision FROM hitl_tasks WHERE id = $1', [taskId]);
  assert.equal(open[0]!.decision, null);
  assert.equal((await db.query('SELECT id FROM s1_work_orders WHERE tenant_id = $1', [TENANT])).length, 0);

  const chosen = await post(`/ui/hitl/${taskId}/decision`, cookie, { decision: 'edit', property_id: 's1prp_1', unit_reference: '4B' });
  assert.equal(chosen.status, 303);
  const config = { ...testConfig(), tenantId: TENANT };
  await harness(db, config).drain();
  const after = await db.query<{ status: string; property_id: string }>('SELECT status, property_id FROM s1_requests WHERE id = $1', [requestId]);
  assert.equal(after[0]!.status, 'triage_ready');
  assert.equal(after[0]!.property_id, 's1prp_1');
});

test('ui: rejecting needs no property', async () => {
  const { requestId, taskId } = await parkWithoutProperty();
  const cookie = await login();
  const rejected = await post(`/ui/hitl/${taskId}/decision`, cookie, { decision: 'reject', note: 'not ours' });
  assert.equal(rejected.status, 303);
  const config = { ...testConfig(), tenantId: TENANT };
  await harness(db, config).drain();
  const after = await db.query<{ status: string }>('SELECT status FROM s1_requests WHERE id = $1', [requestId]);
  assert.equal(after[0]!.status, 'rejected');
});

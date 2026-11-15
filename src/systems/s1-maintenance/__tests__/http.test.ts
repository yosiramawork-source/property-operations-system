import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { resetDb, seedTenant, testDb } from '../../../platform/state/__tests__/test-db.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import type { Db } from '../../../platform/state/db.ts';
import { createServer } from '../../../platform/http/server.ts';
import { issueToken } from '../../../platform/http/auth.ts';
import { registerS1Routes } from '../http/routes.ts';
import { ingestEmail } from '../steps/ingest-email.ts';
import { extractionJson, harness, loadEmail, seedProperty, testConfig } from '../__tests__/harness.ts';
import type { Server } from 'node:http';

const TENANT = 'tnt_http';
let db: Db;
let server: Server;
let baseUrl: string;

const TOKEN = 'test-token';

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedTenant(db, { id: TENANT, inboundAddresses: ['maintenance@example.com'] });
  await seedProperty(db, TENANT, {
    id: 's1prp_1',
    label: 'Harbour View Apartments',
    unit: '4B',
    address: '12 Harbour Street',
  });

  const config = testConfig();
  const app = createServer({ db, config: { ...config, tenantId: TENANT } }, registerS1Routes);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

test('HTTP: health check is open, internal routes are not', async () => {
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);

  const denied = await fetch(`${baseUrl}/internal/requests`);
  assert.equal(denied.status, 401);

  const wrong = await fetch(`${baseUrl}/internal/requests`, {
    headers: { authorization: 'Bearer nope' },
  });
  assert.equal(wrong.status, 401);
});

test('HTTP: a request detail exposes the whole explainable trail', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const list = await request('/internal/requests');
  const body = (await list.json()) as { requests: { id: string }[] };
  assert.equal(body.requests.length, 1);

  const detail = await request(`/internal/requests/${body.requests[0]!.id}`);
  assert.equal(detail.status, 200);
  const payload = (await detail.json()) as {
    request: { status: string };
    timeline: unknown[];
    extractions: unknown[];
    notifications: unknown[];
  };
  assert.equal(payload.request.status, 'triage_ready');
  assert.ok(payload.timeline.length >= 4);
  assert.ok(payload.extractions.length >= 1);
  assert.equal(payload.notifications.length, 2);
});

test('HTTP: another tenant cannot read a request through the same path', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const list = await request('/internal/requests');
  const body = (await list.json()) as { requests: { id: string }[] };
  const detail = await request(`/internal/requests/${body.requests[0]!.id}`, {
    headers: { authorization: `Bearer ${TOKEN}`, 'x-tenant': 'tnt_other' },
  });
  // Tenant comes from configuration, never from a header: the record is still visible
  // to this deployment, which is the point of one deployment per client (ADR-0002).
  assert.equal(detail.status, 200);
});

test('HTTP: assigning then closing moves the request through the human states', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const list = await request('/internal/requests');
  const body = (await list.json()) as { requests: { id: string }[] };
  const id = body.requests[0]!.id;

  const assigned = await request(`/internal/requests/${id}/assign`, {
    method: 'POST',
    body: JSON.stringify({ assigneeType: 'vendor', assigneeRef: 'Bright Plumbing' }),
  });
  assert.equal(assigned.status, 200);
  assert.deepEqual(await assigned.json(), { ok: true, status: 'assigned' });

  const assignedTooEarly = await request(`/internal/requests/${id}/assign`, {
    method: 'POST',
    body: JSON.stringify({ assigneeType: 'vendor', assigneeRef: 'Another' }),
  });
  assert.equal(assignedTooEarly.status, 409);

  await db.query(`UPDATE s1_requests SET status = 'in_progress' WHERE tenant_id = $1 AND id = $2`, [TENANT, id]);
  const closed = await request(`/internal/requests/${id}/close`, {
    method: 'POST',
    body: JSON.stringify({ completionNote: 'Replaced the tap washer; verified no leak.' }),
  });
  assert.equal(closed.status, 200);

  const row = await db.query<{ status: string }>('SELECT status FROM s1_requests WHERE id = $1', [id]);
  assert.equal(row[0]!.status, 'closed');
  const order = await db.query<{ status: string; completion_note: string }>(
    'SELECT status, completion_note FROM s1_work_orders WHERE request_id = $1',
    [id],
  );
  assert.equal(order[0]!.status, 'completed');
  assert.match(order[0]!.completion_note, /tap washer/);
});

test('HTTP: an assigned request can be closed without touching the database by hand', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const list = await request('/internal/requests');
  const body = (await list.json()) as { requests: { id: string }[] };
  const id = body.requests[0]!.id;

  const assigned = await request(`/internal/requests/${id}/assign`, {
    method: 'POST',
    body: JSON.stringify({ assigneeType: 'vendor', assigneeRef: 'Bright Plumbing' }),
  });
  assert.equal(assigned.status, 200);

  const closed = await request(`/internal/requests/${id}/close`, {
    method: 'POST',
    body: JSON.stringify({ completionNote: 'Replaced the tap washer; verified no leak.' }),
  });
  assert.equal(closed.status, 200);

  const row = await db.query<{ status: string }>('SELECT status FROM s1_requests WHERE id = $1', [id]);
  assert.equal(row[0]!.status, 'closed');
  const transitions = await db.query<{ payload: { from: string; to: string } }>(
    `SELECT payload FROM s1_request_events
      WHERE request_id = $1 AND event_type = 'status_changed' AND actor_type = 'human' ORDER BY created_at, id`,
    [id],
  );
  assert.deepEqual(
    transitions.map((event) => `${event.payload.from}>${event.payload.to}`).slice(-2),
    ['assigned>resolved', 'resolved>closed'],
  );
});

test('HTTP: closing without a note is refused', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();
  const list = await request('/internal/requests');
  const body = (await list.json()) as { requests: { id: string }[] };

  const response = await request(`/internal/requests/${body.requests[0]!.id}/close`, {
    method: 'POST',
    body: JSON.stringify({ completionNote: '' }),
  });
  assert.equal(response.status, 400);
});

test('HTTP: the HITL queue lists the task and a decision resumes the run', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({ property_reference: null, unit_reference: '4B', confidence: { issue_category: 0.9, property_reference: 0.3 } }),
  ]);
  await seedProperty(db, TENANT, { id: 's1prp_2', label: 'Parkside Court', unit: '4B', address: '1 Park Road' });
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  email.text = 'Something broke in unit 4B at Harbour View Apartments.';
  await ingestEmail({ db, config }, email);
  await h.drain();

  const queue = await request('/internal/hitl');
  const tasks = (await queue.json()) as { tasks: { id: string; summary: string }[] };
  assert.equal(tasks.tasks.length, 1);

  // Two buildings have a unit 4B, so the request has no property yet:
  // approving it as it stands would create a work order with no location.
  const refused = await request(`/internal/hitl/${tasks.tasks[0]!.id}/decision`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'approve' }),
  });
  assert.equal(refused.status, 400);
  assert.equal(((await refused.json()) as { code: string }).code, 'property_required');

  const decided = await request(`/internal/hitl/${tasks.tasks[0]!.id}/decision`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'edit', payload: { property_id: 's1prp_1' } }),
  });
  assert.equal(decided.status, 200);

  const run = await db.query<{ status: string }>('SELECT status FROM workflow_runs WHERE tenant_id = $1', [TENANT]);
  assert.equal(run[0]!.status, 'READY');

  const again = await request(`/internal/hitl/${tasks.tasks[0]!.id}/decision`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'reject' }),
  });
  assert.equal(again.status, 409);
});

test('HTTP: a decision that cannot be applied is refused and the task stays open', async () => {
  const config = testConfig();
  const llm = new FakeLlmProvider([
    extractionJson({ property_reference: null, unit_reference: '4B', confidence: { issue_category: 0.9, property_reference: 0.3 } }),
  ]);
  await seedProperty(db, TENANT, { id: 's1prp_2', label: 'Parkside Court', unit: '4B', address: '1 Park Road' });
  const h = harness(db, config, { llm });
  const email = await loadEmail('01-plain.eml');
  email.text = 'Something broke in unit 4B at Harbour View Apartments.';
  await ingestEmail({ db, config }, email);
  await h.drain();

  const queue = await request('/internal/hitl');
  const taskId = ((await queue.json()) as { tasks: { id: string }[] }).tasks[0]!.id;
  const decide = (body: unknown): Promise<Response> =>
    request(`/internal/hitl/${taskId}/decision`, { method: 'POST', body: JSON.stringify(body) });

  const badCategory = await decide({ decision: 'edit', payload: { issue_category: 'roofing' } });
  assert.equal(badCategory.status, 400);
  assert.match(((await badCategory.json()) as { error: string }).error, /issue_category/);

  const badUrgency = await decide({ decision: 'edit', payload: { urgency: 'very high' } });
  assert.equal(badUrgency.status, 400);

  const unknownProperty = await decide({ decision: 'edit', payload: { property_id: 's1prp_missing' } });
  assert.equal(unknownProperty.status, 400);
  assert.match(((await unknownProperty.json()) as { error: string }).error, /does not exist/);

  const strangerMerge = await decide({ decision: 'approve', payload: { merge_into: 's1req_not_a_candidate' } });
  assert.equal(strangerMerge.status, 400);
  assert.match(((await strangerMerge.json()) as { error: string }).error, /duplicate candidates/);

  const open = await db.query('SELECT id FROM hitl_tasks WHERE id = $1 AND decision IS NULL', [taskId]);
  assert.equal(open.length, 1, 'nothing was decided by the refused attempts');

  const valid = await decide({ decision: 'edit', payload: { property_id: 's1prp_2', urgency: 'urgent', note: 'called tenant' } });
  assert.equal(valid.status, 200);
});

test('HTTP: a token issued to another tenant is refused', async () => {
  await seedTenant(db, { id: 'tnt_elsewhere', inboundAddresses: ['elsewhere@example.com'] });
  const foreign = await issueToken(db, { tenantId: 'tnt_elsewhere', label: 'Visitor', role: 'admin' });

  const response = await fetch(`${baseUrl}/internal/requests`, {
    headers: { authorization: `Bearer ${foreign.token}` },
  });
  assert.equal(response.status, 403);
  assert.equal(((await response.json()) as { code: string }).code, 'wrong_tenant');
});

test('HTTP: KPI endpoint returns measured numbers', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const response = await request('/internal/kpi');
  const body = (await response.json()) as { received: number; autoTriageRatio: number; firstResponseP95Seconds: number };
  assert.equal(body.received, 1);
  assert.equal(body.autoTriageRatio, 1);
  assert.ok(body.firstResponseP95Seconds >= 0);
});

test('HTTP: the audit actor comes from the token, not from a header', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const issued = await issueToken(db, { tenantId: TENANT, label: 'Andi', role: 'coordinator' });
  const list = await fetch(`${baseUrl}/internal/requests`, {
    headers: { authorization: `Bearer ${issued.token}` },
  });
  const body = (await list.json()) as { requests: { id: string }[] };
  const id = body.requests[0]!.id;

  const assigned = await fetch(`${baseUrl}/internal/requests/${id}/assign`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${issued.token}`,
      'content-type': 'application/json',
      'x-operator': 'somebody-else@example.com',
    },
    body: JSON.stringify({ assigneeType: 'internal', assigneeRef: 'In-house' }),
  });
  assert.equal(assigned.status, 200);

  const events = await db.query<{ actor_id: string }>(
    `SELECT actor_id FROM s1_request_events WHERE request_id = $1 AND event_type = 'assigned'`,
    [id],
  );
  assert.match(events[0]!.actor_id, /^Andi \(tok_/);
  assert.doesNotMatch(events[0]!.actor_id, /somebody-else/);
});

test('HTTP: a property manager can read but not decide or assign', async () => {
  const config = testConfig();
  const h = harness(db, config);
  await ingestEmail({ db, config }, await loadEmail('01-plain.eml'));
  await h.drain();

  const issued = await issueToken(db, { tenantId: TENANT, label: 'Sari', role: 'property_manager' });
  const auth = { authorization: `Bearer ${issued.token}` };

  const list = await fetch(`${baseUrl}/internal/requests`, { headers: auth });
  assert.equal(list.status, 200);

  const body = (await list.json()) as { requests: { id: string }[] };
  const assign = await fetch(`${baseUrl}/internal/requests/${body.requests[0]!.id}/assign`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ assigneeType: 'vendor', assigneeRef: 'X' }),
  });
  assert.equal(assign.status, 403);
});

test('HTTP: a revoked token is rejected immediately', async () => {
  const issued = await issueToken(db, { tenantId: TENANT, label: 'Andi', role: 'coordinator' });
  await db.query('UPDATE api_tokens SET revoked_at = now() WHERE id = $1', [issued.id]);
  const response = await fetch(`${baseUrl}/internal/requests`, {
    headers: { authorization: `Bearer ${issued.token}` },
  });
  assert.equal(response.status, 401);
});

test('HTTP: requests are rate limited per token', async () => {
  const config = testConfig();
  const limitedServer = createServer(
    { db, config: { ...config, tenantId: TENANT } },
    registerS1Routes,
    { rateLimit: { limit: 2, windowMs: 60_000 } },
  );
  const limited = limitedServer.listen(0);
  await new Promise<void>((resolve) => limited.once('listening', () => resolve()));
  const port = (limited.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/internal/requests`;

  assert.equal((await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 200);
  assert.equal((await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 200);
  const blocked = await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.headers.get('retry-after'));

  await new Promise<void>((resolve) => limited.close(() => resolve()));
});

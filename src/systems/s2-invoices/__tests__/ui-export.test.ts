import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { issueToken } from '../../../platform/http/auth.ts';
import { createServer } from '../../../platform/http/server.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { registerHttpOf } from '../../../platform/system-module.ts';
import { resetDb, testDb } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { linesToPdf } from '../../../dev/pdf-writer.ts';
import { SYSTEMS } from '../../registry.ts';
import { decideHitl } from '../../s1-maintenance/http/actions.ts';
import { exportCsv } from '../http/actions.ts';
import { addWorkOrder, invoiceEmail, invoiceJson, invoiceLines, invoiceStatus, s2Harness, s2TestConfig, seedS2, type S2Harness } from './harness.ts';

const TENANT = 'tnt_s2ui';
let db: Db;
let server: Server;
let baseUrl: string;
let h: S2Harness;

beforeEach(async () => {
  db = await testDb();
  await resetDb(db);
  await seedS2(db, TENANT);
  const config = s2TestConfig(TENANT);
  h = s2Harness(db, config, new FakeLlmProvider((request) => {
    if (request.user.includes('INV-2002')) return invoiceJson({ number: 'INV-2002', mr: 'MR-2026-0002', vendor: '=cmd|calc' });
    if (request.user.includes('INV-3003')) return invoiceJson({ number: 'INV-3003', mr: null });
    return invoiceJson();
  }));
  const app = createServer({ db, config }, registerHttpOf(SYSTEMS));
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

async function login(role: 'coordinator' | 'property_manager' = 'coordinator'): Promise<string> {
  const { token } = await issueToken(db, { tenantId: TENANT, label: role === 'coordinator' ? 'Andi' : 'Pat', role });
  const response = await fetch(`${baseUrl}/ui/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: baseUrl },
    body: new URLSearchParams({ token }).toString(),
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

async function twoPayableInvoices(): Promise<void> {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0002' });
  await db.query(`INSERT INTO s2_vendors (id, tenant_id, name, normalized_name, source) VALUES ('s2vnd_evil', $1, '=cmd|calc', 'cmd calc', 'manual')`, [TENANT]);
  await db.query(`UPDATE s1_work_orders SET assignee_ref = '=cmd|calc' WHERE tenant_id = $1 AND request_id IN (SELECT id FROM s1_requests WHERE reference_code = 'MR-2026-0002')`, [TENANT]);
  await h.send(invoiceEmail());
  const second = { number: 'INV-2002', mr: 'MR-2026-0002', vendor: '=cmd|calc' };
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines(second)), from: 'x@evil.example' }));
  await h.drain();
}

test('S2 pages: the list shows what is payable; one export batch takes them all, and its file never changes', async () => {
  await twoPayableInvoices();
  assert.deepEqual((await invoiceStatus(db, TENANT)).map((i) => i.status), ['matched', 'matched']);
  const cookie = await login();
  const list = await (await fetch(`${baseUrl}/ui/invoices`, { headers: { cookie } })).text();
  assert.match(list, /Ready to pay \(2\)/);
  assert.match(list, /href="\/ui\/invoices"/, 'the header links to the invoice pages');

  const created = await post('/ui/invoices/export', cookie);
  assert.equal(created.status, 200);
  const page = await created.text();
  const batchId = page.match(/s2exp_[0-9A-Z]+/)![0];
  assert.deepEqual((await invoiceStatus(db, TENANT)).map((i) => i.status), ['exported', 'exported']);

  const first = await fetch(`${baseUrl}/ui/invoices/exports/${batchId}`, { headers: { cookie } });
  assert.equal(first.headers.get('content-type'), 'text/csv; charset=utf-8');
  const csv = await first.text();
  const again = await (await fetch(`${baseUrl}/ui/invoices/exports/${batchId}`, { headers: { cookie } })).text();
  assert.equal(again, csv, 'a re-download is byte for byte the same');
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /^batch_id,vendor_name,invoice_number/);
  assert.ok(lines.some((line) => line.includes(",'=cmd|calc,")), 'a formula from a vendor name is made inert');
  assert.ok(lines.some((line) => line.includes('Budi Plumbing Services,INV-1001,2026-11-10,,USD,450.00,45.00,495.00,MR-2026-0001')));

  const nothing = await post('/ui/invoices/export', cookie);
  assert.equal(nothing.status, 409, 'an invoice lands in exactly one batch');

  // A stored value changed behind the batch's back: the file is refused, not served.
  await db.query(`UPDATE s2_invoices SET invoice_number = 'INV-9999' WHERE tenant_id = $1 AND invoice_number = 'INV-1001'`, [TENANT]);
  const changed = await exportCsv({ db, config: h.config }, batchId);
  assert.equal(changed.ok, false);
});

test('S2 pages: a person picks the work order in the review form; a property manager cannot', async () => {
  const { workOrderId } = await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines({ number: 'INV-3003', mr: null })) }));
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  assert.equal(invoice!.status, 'needs_review');

  const viewer = await login('property_manager');
  const refused = await post(`/ui/invoices/${invoice!.id}/decision`, viewer, { decision: 'approve', work_order_id: workOrderId });
  assert.equal(refused.status, 403);

  const cookie = await login();
  const detail = await (await fetch(`${baseUrl}/ui/invoices/${invoice!.id}`, { headers: { cookie } })).text();
  assert.match(detail, /MR-2026-0001/);
  assert.match(detail, /no_reference/);
  const decided = await post(`/ui/invoices/${invoice!.id}/decision`, cookie, { decision: 'approve', work_order_id: workOrderId });
  assert.equal(decided.status, 303);
  await h.drain();
  assert.equal((await invoiceStatus(db, TENANT))[0]!.status, 'matched');

  // Taken back before export: the work order is free for the right invoice.
  const takenBack = await post(`/ui/invoices/${invoice!.id}/reject-matched`, cookie, { reason_code: 'wrong_vendor', note: 'Sent by mistake' });
  assert.equal(takenBack.status, 303);
  const released = await db.query<{ status: string }>(`SELECT status FROM s2_invoice_matches WHERE invoice_id = $1`, [invoice!.id]);
  assert.equal(released[0]!.status, 'released');
  assert.equal((await invoiceStatus(db, TENANT))[0]!.status, 'rejected');
});

test('S2 pages: a missing S1 view answers 503 and leaves the task open; the timeline shows S2\'s reason, also on old rows', async () => {
  const { workOrderId } = await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  await h.send(invoiceEmail({ pdf: linesToPdf(invoiceLines({ number: 'INV-3003', mr: null })) }));
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  const cookie = await login();
  // A row as it was written before 15 December 2026: the platform's category in `reason`.
  await db.query(`UPDATE s2_invoice_events SET reason = 'rule_conflict' WHERE tenant_id = $1 AND event_type = 'review_opened'`, [TENANT]);
  const detail = await (await fetch(`${baseUrl}/ui/invoices/${invoice!.id}`, { headers: { cookie } })).text();
  assert.match(detail, /<td>review_opened<\/td><td>system<\/td><td>no_reference<\/td>/);

  const decision = { decision: 'approve', work_order_id: workOrderId };
  await db.query('ALTER VIEW s1_work_order_lookup_v1 RENAME TO s1_work_order_lookup_v1_hidden');
  try {
    const answer = await post(`/ui/invoices/${invoice!.id}/decision`, cookie, decision);
    assert.equal(answer.status, 503);
    assert.match(await answer.text(), /Temporarily unavailable/);
  } finally {
    await db.query('ALTER VIEW s1_work_order_lookup_v1_hidden RENAME TO s1_work_order_lookup_v1');
  }
  assert.equal((await post(`/ui/invoices/${invoice!.id}/decision`, cookie, decision)).status, 303, 'the same decision works once the view is back');
});

test('S2 pages: a typed amount is checked by code before it reaches the worker', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001', status: 'assigned' });
  await h.send(invoiceEmail());
  await h.drain();
  const [invoice] = await invoiceStatus(db, TENANT);
  const cookie = await login();
  const bad = await post(`/ui/invoices/${invoice!.id}/decision`, cookie, { decision: 'edit', total: '1,25' });
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /is not an amount/);
});

test('S1 and S2 share hitl_tasks but never answer each other\'s', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001', status: 'assigned' });
  await h.send(invoiceEmail());
  await h.drain();
  const task = await db.query<{ id: string }>('SELECT id FROM hitl_tasks WHERE tenant_id = $1', [TENANT]);
  assert.equal(task.length, 1);

  const result = await decideHitl({ db, config: h.config }, { tokenId: 'tok_x', actorId: 'Andi', role: 'coordinator', tenantId: TENANT } as never, task[0]!.id, { decision: 'approve' });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.status, 404);

  const cookie = await login();
  const s1Queue = await (await fetch(`${baseUrl}/ui`, { headers: { cookie } })).text();
  assert.doesNotMatch(s1Queue, /INV-1001/);
  const s2List = await (await fetch(`${baseUrl}/ui/invoices`, { headers: { cookie } })).text();
  assert.match(s2List, /Needs review \(1\)/);
});

test('one mailbox, two systems: mail to the S1 address becomes a request, mail to the plus address an invoice', async () => {
  await addWorkOrder(db, TENANT, { reference: 'MR-2026-0001' });
  const repair = invoiceEmail({ pdf: null, to: ['maintenance@example.com'], subject: 'Leak', text: 'The kitchen tap in unit 4B leaks.' });
  const outcome = await h.send(repair);
  assert.equal(outcome.kind, 'routed');
  assert.deepEqual(outcome.kind === 'routed' ? outcome.results.map((r) => r.systemKey) : [], ['s1-maintenance']);
  await h.send(invoiceEmail());
  const events = await db.query<{ type: string }>('SELECT type FROM events WHERE tenant_id = $1 ORDER BY received_at', [TENANT]);
  assert.deepEqual(events.map((e) => e.type), ['maintenance.request.received', 'invoice.document.received']);
});

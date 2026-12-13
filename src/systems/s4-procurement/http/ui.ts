import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type express from 'express';
import type { Response } from 'express';
import type { AuthContext } from '../../../platform/http/auth.ts';
import { formatTime, html, page, sendHtml, type SafeHtml } from '../../../platform/http/html.ts';
import { authOf, fail, type ServerDeps } from '../../../platform/http/server.ts';
import { expireOverdue } from '../../../platform/hitl/service.ts';
import { exponentOf, formatMinor } from '../../../shared/money.ts';
import { REJECT_REASONS } from '../domain/decision.ts';
import { assignmentMismatch, poAllowedByS1, quoteEligibility } from '../domain/eligibility.ts';
import { clearlyCheapest } from '../domain/selection.ts';
import { formatMoney, renderTemplate } from '../domain/templates.ts';
import { readOpenWorkOrders, readVendors, readWorkOrder } from '../state/contracts.ts';
import { comparable, currentListVersion, loadPo, quotesOf } from '../state/orders.ts';
import { invitationsOf, loadRfq } from '../state/rfqs.ts';
import { inviteData, poIssueData } from '../steps/email.ts';
import { s4Metrics } from '../report.ts';
import { S4_SYSTEM_KEY } from '../system-key.ts';
import {
  answer,
  approve,
  cancelOrder,
  cancelRequest,
  canAct,
  closeNotice,
  createDraft,
  decideMessage,
  extend,
  heldTaskOfPo,
  mismatchHandled,
  openTaskOfMessage,
  parseFormAmount,
  recheckHeld,
  s4ConfigOrNull,
  select,
  sendDraft,
  type ActionResult,
} from './actions.ts';

/**
 * The procurement pages (S4 design §11), ADR-0008: rendered on the server, no
 * script, every value escaped (subjects, bodies and PDF text are written by
 * vendors). Each form calls the same action as the JSON API under
 * /internal/procurement.
 */

const BASE = '/ui/procurement';

const NOTICES: Record<string, string> = {
  draft: 'Draft saved. Read every email below as the vendor will see it, then send.',
  sent: 'Sent to the worker. The emails go out on its next pass.',
  extended: 'Deadline changed. Vendors are not emailed about it; one new reminder is scheduled.',
  selected: 'Vendor chosen. The purchase order now waits for approval.',
  approved: 'Approved. The worker checks S1 once more, then sends the purchase order.',
  answered: 'Answer recorded.',
  cancelled: 'Cancelled.',
  closing: 'Closing notice requested. The worker sends it to the vendors who should get it.',
  handled: 'Marked as handled.',
  decided: 'Decision saved. The worker continues this message on its next pass.',
  recheck: 'The worker checks S1 again on its next pass.',
};

type Outcome = { status?: number; notice?: string | null; error?: string | null };
type Tenant = { timezone: string; locale: string };

function field(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function fields(body: Record<string, unknown>, name: string): string[] {
  const value = body[name];
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
}

function wholeNumber(value: string | undefined): number | undefined {
  return value !== undefined && /^\d{1,4}$/.test(value) ? Number(value) : undefined;
}

function age(date: Date): string {
  const hours = (Date.now() - new Date(date).getTime()) / 3_600_000;
  return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} d`;
}

async function tenantOf(deps: ServerDeps): Promise<Tenant> {
  const rows = await deps.db.query<Tenant>('SELECT timezone, locale FROM tenants WHERE id = $1', [deps.config.tenantId]);
  return rows[0] ?? { timezone: 'UTC', locale: 'en' };
}

function notFound(response: Response, auth: AuthContext, what: string): void {
  sendHtml(response, 404, page({ title: 'Not found', operator: auth, error: `This ${what} does not exist.`, body: html`<p><a href="${BASE}">Back to procurement</a></p>` }));
}

const money = (minor: string | number, currency: string): string => formatMoney(Number(minor), currency);

/** An email exactly as the vendor receives it (design §2, §10.3): the same renderer as the worker. */
function emailPreview(to: string, rendered: { subject: string; text: string }): SafeHtml {
  return html`<div class="card"><p><strong>To:</strong> ${to}<br><strong>Subject:</strong> ${rendered.subject}</p><pre>${rendered.text}</pre></div>`;
}

function timeline(events: { event_type: string; actor_type: string; actor_id: string | null; reason: string | null; created_at: Date }[]): SafeHtml {
  if (events.length === 0) return html`<p class="muted">Nothing yet.</p>`;
  return html`<table><tr><th>When</th><th>What</th><th>Who</th><th>Why</th></tr>
    ${events.map((e) => html`<tr><td>${formatTime(e.created_at)}</td><td>${e.event_type}</td><td>${e.actor_type === 'human' ? (e.actor_id ?? '') : 'system'}</td><td>${e.reason ?? ''}</td></tr>`)}</table>`;
}

// ---------------------------------------------------------------- list

async function renderList(deps: ServerDeps, response: Response, outcome: Outcome = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  await expireOverdue(deps.db);
  const config = await s4ConfigOrNull(deps);
  const [pastDeadline, pending, held, unanswered, queue, rfqs] = await Promise.all([
    deps.db.query<{ id: string; reference_code: string; deadline_at: Date }>(`SELECT id, reference_code, deadline_at FROM s4_rfqs WHERE tenant_id = $1 AND status = 'open' AND deadline_at < now() ORDER BY deadline_at`, [tenantId]),
    deps.db.query<{ id: string; reference_code: string; vendor_name: string; amount_minor: string; currency: string; selected_at: Date }>(
      `SELECT id, reference_code, vendor_name, amount_minor, currency, selected_at FROM s4_purchase_orders WHERE tenant_id = $1 AND status = 'pending_approval' ORDER BY selected_at`,
      [tenantId],
    ),
    deps.db.query<{ id: string; reference_code: string; vendor_name: string; summary: string }>(
      `SELECT p.id, p.reference_code, p.vendor_name, h.summary FROM s4_purchase_orders p
         JOIN events e ON e.tenant_id = p.tenant_id AND e.source = 'manual' AND e.external_id = p.id || '#send'
         JOIN workflow_runs r ON r.event_id = e.id
         JOIN hitl_tasks h ON h.run_id = r.id AND h.step_name = 'recheck' AND h.decision IS NULL
        WHERE p.tenant_id = $1 AND p.status = 'approved'`,
      [tenantId],
    ),
    deps.db.query<{ id: string; reference_code: string; vendor_name: string; sent_at: Date }>(`SELECT id, reference_code, vendor_name, sent_at FROM s4_purchase_orders WHERE tenant_id = $1 AND status = 'sent' ORDER BY sent_at`, [tenantId]),
    deps.db.query<{ count: number }>(`SELECT count(*)::int AS count FROM s4_messages WHERE tenant_id = $1 AND status = 'needs_review'`, [tenantId]),
    deps.db.query<{ id: string; reference_code: string; status: string; request_reference: string; deadline_at: Date | null; invited: number; quotes: number }>(
      `SELECT r.id, r.reference_code, r.status, r.request_reference, r.deadline_at,
              (SELECT count(*)::int FROM s4_rfq_vendors v WHERE v.rfq_id = r.id) AS invited,
              (SELECT count(*)::int FROM s4_quotes q JOIN s4_rfq_vendors v ON v.id = q.rfq_vendor_id WHERE v.rfq_id = r.id AND q.status = 'active') AS quotes
         FROM s4_rfqs r WHERE r.tenant_id = $1 ORDER BY r.created_at DESC LIMIT 100`,
      [tenantId],
    ),
  ]);
  const body = html`
${config === null ? html`<p class="error">S4 is not enabled for this tenant, or its configuration is invalid (alert s4_config_invalid).</p>` : ''}
<p><a href="${BASE}/new">Request quotes for a work order</a> · <a href="${BASE}/messages">Vendor messages to review (${queue[0]?.count ?? 0})</a></p>
<section>
  <h2>Needs action</h2>
  ${pastDeadline.length + pending.length + held.length + unanswered.length === 0 ? html`<p class="muted">Nothing is waiting.</p>` : ''}
  ${held.length > 0 ? html`<h3>Purchase orders held (S1 changed)</h3><ul>${held.map((p) => html`<li><a href="${BASE}/pos/${p.id}">${p.reference_code}</a> ${p.vendor_name}: ${p.summary}</li>`)}</ul>` : ''}
  ${pending.length > 0 ? html`<h3>Waiting for approval</h3><ul>${pending.map((p) => html`<li><a href="${BASE}/pos/${p.id}">${p.reference_code}</a> ${p.vendor_name}, ${money(p.amount_minor, p.currency)}, chosen ${age(p.selected_at)} ago</li>`)}</ul>` : ''}
  ${unanswered.length > 0 ? html`<h3>Sent, vendor has not answered</h3><ul>${unanswered.map((p) => html`<li><a href="${BASE}/pos/${p.id}">${p.reference_code}</a> ${p.vendor_name}, sent ${age(p.sent_at)} ago</li>`)}</ul>` : ''}
  ${pastDeadline.length > 0 ? html`<h3>Past the deadline</h3><ul>${pastDeadline.map((r) => html`<li><a href="${BASE}/rfqs/${r.id}">${r.reference_code}</a>, deadline ${formatTime(r.deadline_at)}</li>`)}</ul>` : ''}
</section>
<section>
  <h2>Requests for quotes</h2>
  ${rfqs.length === 0 ? html`<p class="muted">None yet.</p>` : html`<table><tr><th>Request</th><th>Work order</th><th>Status</th><th>Deadline</th><th>Invited</th><th>Active quotes</th></tr>
    ${rfqs.map((r) => html`<tr><td><a href="${BASE}/rfqs/${r.id}">${r.reference_code}</a></td><td>${r.request_reference}</td><td>${r.status}</td><td>${r.deadline_at ? formatTime(r.deadline_at) : '—'}</td><td>${r.invited}</td><td>${r.quotes}</td></tr>`)}</table>`}
</section>`;
  sendHtml(response, outcome.status ?? 200, page({ title: 'Procurement', body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

// ---------------------------------------------------------------- request quotes

async function renderNew(deps: ServerDeps, response: Response, outcome: Outcome = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const [orders, existing] = await Promise.all([
    readOpenWorkOrders(deps.db, tenantId),
    deps.db.query<{ id: string; work_order_id: string; reference_code: string }>(`SELECT id, work_order_id, reference_code FROM s4_rfqs WHERE tenant_id = $1 AND status <> 'cancelled'`, [tenantId]),
  ]);
  const body = html`
<p class="muted">Work orders in S1 that wait for a vendor and have none assigned (design §2). An emergency has no button: assign a vendor directly in S1.</p>
${orders.length === 0 ? html`<p class="muted">No work order is waiting for a vendor.</p>` : html`<table><tr><th>Request</th><th>Property</th><th>Category</th><th>Urgency</th><th></th></tr>
  ${orders.map((o) => {
    const rfq = existing.find((r) => r.work_order_id === o.work_order_id);
    const eligible = quoteEligibility(o);
    const action = rfq
      ? html`<a href="${BASE}/rfqs/${rfq.id}">${rfq.reference_code}</a>`
      : !eligible.ok && eligible.reason === 'emergency'
        ? html`<span class="emergency">emergency: assign a vendor directly in S1</span>`
        : eligible.ok && canAct(auth)
          ? html`<a href="${BASE}/new/${o.work_order_id}">Write a request</a>`
          : html`<span class="muted">${eligible.ok ? 'read only' : eligible.reason}</span>`;
    return html`<tr><td>${o.reference_code}</td><td>${o.property_label ?? '—'} ${o.unit_reference ?? ''}</td><td>${o.issue_category}</td><td>${o.urgency}</td><td>${action}</td></tr>`;
  })}</table>`}`;
  sendHtml(response, outcome.status ?? 200, page({ title: 'Request quotes', body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

async function renderDraftForm(deps: ServerDeps, response: Response, workOrderId: string, outcome: Outcome = {}, values: { scope?: string | undefined } = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const order = await readWorkOrder(deps.db, tenantId, workOrderId);
  if (!order) return notFound(response, auth, 'work order');
  const vendors = (await readVendors(deps.db, tenantId, { activeOnly: true })).filter((v) => v.emails.length > 0);
  const body = html`
<section class="card">
  <p><strong>${order.reference_code}</strong> · ${order.property_label ?? 'no property'} ${order.unit_reference ?? ''} · ${order.issue_category} · ${order.urgency}</p>
  <p class="muted">S1 description, as material only. It is <strong>not</strong> copied: it may hold the tenant's words, name or phone number.</p>
  <pre>${order.description_normalized ?? '—'}</pre>
</section>
<form method="post" action="${BASE}/rfqs">
  <input type="hidden" name="work_order_id" value="${order.work_order_id}">
  <p><label>Scope of work, as vendors will read it (20 to 4,000 characters; no email address or phone number)<br>
  <textarea name="scope" rows="6" cols="80" required>${values.scope ?? ''}</textarea></label></p>
  <fieldset><legend>Vendors (one to three; one address each)</legend>
  ${vendors.length === 0 ? html`<p class="muted">No active S2 vendor has an email address.</p>` : vendors.map((v) => html`<p><strong>${v.name}</strong><br>
    ${v.emails.map((email) => html`<label><input type="checkbox" name="vendor" value="${v.vendor_id}|${email}"> ${email}</label> `)}</p>`)}
  </fieldset>
  <p><button type="submit">Save draft and preview</button></p>
</form>`;
  sendHtml(response, outcome.status ?? 200, page({ title: 'New request for quotes', body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

// ---------------------------------------------------------------- one request

async function renderRfq(deps: ServerDeps, response: Response, rfqId: string, outcome: Outcome = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const rfq = await loadRfq(deps.db, tenantId, rfqId);
  if (!rfq) return notFound(response, auth, 'request for quotes');
  const [config, tenant, invitations, quotes, version, pos, messages, events] = await Promise.all([
    s4ConfigOrNull(deps),
    tenantOf(deps),
    invitationsOf(deps.db, tenantId, rfq.id),
    quotesOf(deps.db, tenantId, rfq.id),
    currentListVersion(deps.db, tenantId, rfq.id),
    deps.db.query<{ id: string; reference_code: string; vendor_name: string; amount_minor: string; currency: string; status: string }>(
      `SELECT id, reference_code, vendor_name, amount_minor, currency, status FROM s4_purchase_orders WHERE tenant_id = $1 AND rfq_id = $2 ORDER BY created_at`,
      [tenantId, rfq.id],
    ),
    deps.db.query<{ id: string; from_address: string; subject: string | null; status: string; received_at: Date; code: string }>(
      `SELECT m.id, m.from_address, m.subject, m.status, m.received_at, v.code FROM s4_messages m JOIN s4_rfq_vendors v ON v.id = m.rfq_vendor_id
        WHERE m.tenant_id = $1 AND v.rfq_id = $2 ORDER BY m.received_at`,
      [tenantId, rfq.id],
    ),
    deps.db.query<{ event_type: string; actor_type: string; actor_id: string | null; reason: string | null; created_at: Date }>(
      `SELECT event_type, actor_type, actor_id, reason, created_at FROM s4_events WHERE tenant_id = $1 AND rfq_id = $2 ORDER BY created_at, id`,
      [tenantId, rfq.id],
    ),
  ]);
  const act = canAct(auth) && config !== null;
  const active = quotes.filter((q) => q.status === 'active');
  const cheapest = clearlyCheapest(active.map(comparable));
  const hasActivePo = pos.some((p) => ['pending_approval', 'approved', 'sent', 'accepted'].includes(p.status));
  const exponent = exponentOf(config?.currency ?? 'USD');
  const pastDeadline = rfq.status === 'open' && rfq.deadline_at !== null && rfq.deadline_at.getTime() < Date.now();

  const draftPart =
    rfq.status === 'draft' && config
      ? html`<section><h2>Preview: the emails exactly as each vendor will receive them</h2>
    <p class="muted">The deadline shown assumes you send now with ${config.defaultDeadlineHours} hours. Check that nothing names the tenant.</p>
    ${invitations.map((i) => emailPreview(i.vendor_email, renderTemplate(inviteData(rfq, i, new Date(Date.now() + config.defaultDeadlineHours * 3_600_000), tenant.timezone, config), tenant.locale)))}
    ${act ? html`<form method="post" action="${BASE}/rfqs/${rfq.id}/send"><label>Deadline in hours from now (${config.deadlineMinHours}–${config.deadlineMaxHours})
      <input name="deadline_hours" value="${config.defaultDeadlineHours}" size="4"></label> <button type="submit">Send to vendors</button></form>` : ''}
  </section>`
      : '';

  const comparison = html`<section><h2>Quotes</h2>
  ${active.length === 0 ? html`<p class="muted">No active quote yet.</p>` : html`
  <p>${cheapest.quoteId ? html`Clearly cheapest: <strong>${active.find((q) => q.quote_id === cheapest.quoteId)?.code ?? ''}</strong>.` : html`<strong>Prices cannot be compared directly</strong>: ${'reasons' in cheapest ? cheapest.reasons.join(', ') : ''}.`}</p>
  <table><tr><th>Vendor</th><th>Total</th><th>Tax</th><th>Can start</th><th>Valid until</th><th>Marks</th>${act && rfq.status === 'open' && !hasActivePo ? html`<th>Choose</th>` : ''}</tr>
  ${active.map((q) => html`<tr><td>${q.code}<br>${q.vendor_name}</td><td>${money(q.total_minor, q.currency)}</td><td>${q.tax_status}</td><td>${q.available_from ?? '—'}</td><td>${q.valid_until ?? '—'}</td>
    <td>${[q.is_conditional ? 'conditional' : '', q.valid_until && q.valid_until < new Date().toISOString().slice(0, 10) ? 'expired' : ''].filter(Boolean).join(', ')}</td>
    ${act && rfq.status === 'open' && !hasActivePo ? html`<td><form method="post" action="${BASE}/rfqs/${rfq.id}/select">
      <input type="hidden" name="quote_id" value="${q.quote_id}"><input type="hidden" name="list_version" value="${version}">
      <label>Final amount incl. tax <input name="amount" value="${formatMinor(Number(q.total_minor), exponent)}" size="10"></label><br>
      <label>Tax <select name="tax_basis"><option value="included">included</option><option value="not_applicable">vendor charges none</option></select></label><br>
      <label>Start date <input name="start_date" value="${q.available_from ?? ''}" size="10" placeholder="YYYY-MM-DD"></label><br>
      <label>Reason (required when it is not the clearly cheapest, fewer than two quotes, the amount differs, conditional or expired)<br><textarea name="reason" rows="2" cols="40"></textarea></label><br>
      <button type="submit">Choose this vendor</button></form></td>` : ''}</tr>`)}</table>`}
  </section>`;

  const actions = act
    ? html`<section><h2>Actions</h2>
    ${rfq.status === 'open' ? html`<form method="post" action="${BASE}/rfqs/${rfq.id}/extend"><label>New deadline, hours from now <input name="hours" size="4"></label> <button type="submit">Change deadline</button></form>` : ''}
    ${rfq.status === 'draft' || rfq.status === 'open' ? html`<form method="post" action="${BASE}/rfqs/${rfq.id}/cancel"><label>Reason <input name="reason" size="50" required></label> <button type="submit">Cancel this request</button></form>` : ''}
    ${rfq.status === 'completed' || rfq.status === 'cancelled' ? html`<form method="post" action="${BASE}/rfqs/${rfq.id}/close"><button type="submit">Tell the other vendors it is closed</button></form>` : ''}
  </section>`
    : '';

  const body = html`
<p><a href="${BASE}">Procurement</a></p>
<section class="card"><p><strong>${rfq.reference_code}</strong> · ${rfq.status}${pastDeadline ? html` · <span class="urgent">past the deadline</span>` : ''} · work order ${rfq.request_reference}<br>
  ${rfq.property_snapshot ? `${rfq.property_snapshot.label}, ${rfq.property_snapshot.address_line1 ?? ''} ${rfq.property_snapshot.city ?? ''}, unit ${rfq.property_snapshot.unit_reference ?? '—'}` : 'no property'}<br>
  Deadline: ${rfq.deadline_at ? formatTime(rfq.deadline_at) : 'not sent yet'} · written by ${rfq.created_by}${rfq.opened_by ? ` · sent by ${rfq.opened_by}` : ''}</p>
  <pre>${rfq.scope_text}</pre></section>
${draftPart}
<section><h2>Vendors invited</h2><table><tr><th>Code</th><th>Vendor</th><th>Address</th><th>Status</th><th>Sent</th><th>First reply</th></tr>
  ${invitations.map((i) => html`<tr><td>${i.code}</td><td>${i.vendor_name}</td><td>${i.vendor_email}</td><td>${i.status}${i.status === 'sent' && !i.first_reply_at ? ' (no answer yet)' : ''}</td><td>${i.sent_at ? formatTime(i.sent_at) : '—'}</td><td>${i.first_reply_at ? formatTime(i.first_reply_at) : '—'}</td></tr>`)}</table></section>
${rfq.status === 'draft' ? '' : comparison}
${pos.length > 0 ? html`<section><h2>Purchase orders</h2><ul>${pos.map((p) => html`<li><a href="${BASE}/pos/${p.id}">${p.reference_code}</a> ${p.vendor_name}, ${money(p.amount_minor, p.currency)}, ${p.status}</li>`)}</ul></section>` : ''}
${messages.length > 0 ? html`<section><h2>Vendor messages</h2><table><tr><th>Received</th><th>Invitation</th><th>From</th><th>Subject</th><th>Status</th></tr>
  ${messages.map((m) => html`<tr><td>${formatTime(m.received_at)}</td><td>${m.code}</td><td>${m.from_address}</td><td><a href="${BASE}/messages/${m.id}">${m.subject ?? '(no subject)'}</a></td><td>${m.status}</td></tr>`)}</table></section>` : ''}
${actions}
<section><h2>Timeline</h2>${timeline(events)}</section>`;
  sendHtml(response, outcome.status ?? 200, page({ title: `Request ${rfq.reference_code}`, body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

// ---------------------------------------------------------------- one purchase order

async function renderPo(deps: ServerDeps, response: Response, poId: string, outcome: Outcome = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const po = await loadPo(deps.db, tenantId, poId);
  if (!po) return notFound(response, auth, 'purchase order');
  const [config, tenant, workOrder, held, invitation, quote, events, replacement] = await Promise.all([
    s4ConfigOrNull(deps),
    tenantOf(deps),
    readWorkOrder(deps.db, tenantId, po.work_order_id),
    heldTaskOfPo(deps, po.id),
    deps.db.query<{ code: string }>('SELECT code FROM s4_rfq_vendors WHERE tenant_id = $1 AND id = $2', [tenantId, po.rfq_vendor_id]),
    deps.db.query<{ message_id: string; total_minor: string; currency: string; tax_status: string; status: string }>('SELECT message_id, total_minor, currency, tax_status, status FROM s4_quotes WHERE tenant_id = $1 AND id = $2', [tenantId, po.quote_id]),
    deps.db.query<{ event_type: string; actor_type: string; actor_id: string | null; reason: string | null; created_at: Date }>(
      `SELECT event_type, actor_type, actor_id, reason, created_at FROM s4_events WHERE tenant_id = $1 AND purchase_order_id = $2 ORDER BY created_at, id`,
      [tenantId, po.id],
    ),
    deps.db.query(`SELECT 1 FROM s4_purchase_orders WHERE tenant_id = $1 AND work_order_id = $2 AND vendor_id = $3 AND id <> $4 AND status IN ('pending_approval','approved','sent','accepted')`, [tenantId, po.work_order_id, po.vendor_id, po.id]),
  ]);
  const act = canAct(auth) && config !== null;
  const code = invitation[0]?.code ?? '';
  const s1 = poAllowedByS1(workOrder, po.vendor_names_normalized);
  const mismatch = assignmentMismatch({
    poStatus: po.status,
    poWasSent: po.sent_at !== null,
    vendorNamesNormalized: po.vendor_names_normalized,
    replacedBySameVendor: replacement.length > 0,
    answeredAt: po.answered_at,
    handledAt: po.mismatch_handled_at,
    workOrder,
    alertHours: config?.assignmentAlertHours ?? 4,
    now: new Date(),
  });
  const facts = po.selection_facts as { reasons_required?: string[]; not_comparable?: string[] };
  const body = html`
<p><a href="${BASE}">Procurement</a> · <a href="${BASE}/rfqs/${po.rfq_id}">the request</a></p>
<section class="card"><p><strong>${po.reference_code}</strong> · ${po.status}${held ? html` · <span class="urgent">held</span>` : ''}<br>
  ${po.vendor_name} (${po.vendor_email}) · ${code} · work order ${po.request_reference}<br>
  ${money(po.amount_minor, po.currency)}, tax ${po.tax_basis}${po.start_date ? `, start ${po.start_date}` : ''}</p>
  <p>Chosen by ${po.selected_by} on ${formatTime(po.selected_at)}${po.selection_reason ? html`: “${po.selection_reason}”` : ''}<br>
  <span class="muted">Why a reason was needed: ${(facts.reasons_required ?? []).join(', ') || 'none'}</span><br>
  ${po.approved_by ? `Approved by ${po.approved_by} (${po.approved_by_role ?? ''}) on ${formatTime(po.approved_at)}` : `Approval limit ${money(po.approval_limit_minor, po.currency)}: above it a second admin approves.`}<br>
  ${po.sent_at ? `Sent ${formatTime(po.sent_at)}. ` : ''}${po.answered_at ? `Answer: ${po.status} (${po.answered_by ?? ''}), ${po.answer_note ?? ''}. ` : ''}${po.cancelled_at ? `Cancelled by ${po.cancelled_by ?? ''}: ${po.cancel_reason ?? ''}.` : ''}</p>
  <p>Original quote: ${quote[0] ? html`<a href="${BASE}/messages/${quote[0].message_id}">${money(quote[0].total_minor, quote[0].currency)}, tax ${quote[0].tax_status}</a> (${quote[0].status})` : '—'}</p></section>
<section><h2>S1 now</h2>
  <p>${workOrder ? `Request ${workOrder.request_status}, work order ${workOrder.work_order_status}, assigned to ${workOrder.assignee_ref ?? 'nobody'}, urgency ${workOrder.urgency}` : 'The work order is no longer in S1.'}</p>
  <p>${s1.ok ? (s1.emergency ? html`<span class="emergency">Urgency is now emergency; the PO is not held for it.</span>` : 'S1 allows this purchase order.') : html`<span class="urgent">S1 no longer allows this purchase order: ${s1.reason}.</span>`}</p>
  ${mismatch ? html`<p class="${mismatch.alert ? 'urgent' : 'muted'}">${mismatch.state === 'not_assigned_in_s1' ? 'Not assigned in S1 yet.' : mismatch.state === 'different_vendor_in_s1' ? 'S1 names a different vendor.' : 'The PO is cancelled but S1 still names this vendor.'}</p>
    ${act ? html`<form method="post" action="${BASE}/pos/${po.id}/mismatch-handled"><label>What was done <input name="note" size="50" required></label> <button type="submit">Mark as handled</button></form>` : ''}` : ''}
</section>
${held ? html`<section class="card"><h2>Held</h2><p>${held.summary}</p>${act ? html`<form method="post" action="${BASE}/pos/${po.id}/recheck"><button type="submit">Check S1 again</button></form>` : ''}</section>` : ''}
${config ? html`<section><h2>The purchase order email, as the vendor receives it</h2>${emailPreview(po.vendor_email, renderTemplate(poIssueData(po, code, config), tenant.locale))}</section>` : ''}
${act ? html`<section><h2>Actions</h2>
  ${po.status === 'pending_approval' ? html`<form method="post" action="${BASE}/pos/${po.id}/approve"><button type="submit">Approve and send</button></form>` : ''}
  ${po.status === 'sent' ? html`<form method="post" action="${BASE}/pos/${po.id}/answer"><label>How did the vendor answer (email or phone)? <input name="note" size="40" required></label>
    <button type="submit" name="answer" value="accepted">Vendor accepted</button> <button type="submit" name="answer" value="refused">Vendor refused</button></form>` : ''}
  ${['pending_approval', 'approved', 'sent', 'accepted'].includes(po.status) ? html`<form method="post" action="${BASE}/pos/${po.id}/cancel"><label>Reason <input name="reason" size="50" required></label> <button type="submit">Cancel this purchase order</button></form>` : ''}
</section>` : ''}
<section><h2>Timeline</h2>${timeline(events)}</section>`;
  sendHtml(response, outcome.status ?? 200, page({ title: `Purchase order ${po.reference_code}`, body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

// ---------------------------------------------------------------- vendor messages

async function renderQueue(deps: ServerDeps, response: Response, outcome: Outcome = {}): Promise<void> {
  const auth = authOf(response);
  await expireOverdue(deps.db);
  const rows = await deps.db.query<{ id: string; subject: string | null; from_address: string; review_reasons: string[]; received_at: Date; code: string | null }>(
    `SELECT m.id, m.subject, m.from_address, m.review_reasons, m.received_at, v.code FROM s4_messages m LEFT JOIN s4_rfq_vendors v ON v.id = m.rfq_vendor_id
      WHERE m.tenant_id = $1 AND m.status = 'needs_review' ORDER BY m.received_at`,
    [deps.config.tenantId],
  );
  const body = html`<p><a href="${BASE}">Procurement</a></p>
<p class="muted">Vendor emails the system did not record on its own. Nothing here was answered.</p>
${rows.length === 0 ? html`<p class="muted">Nothing is waiting.</p>` : html`<table><tr><th>Subject</th><th>From</th><th>Proposed invitation</th><th>Why</th><th>Waiting</th></tr>
  ${rows.map((m) => html`<tr><td><a href="${BASE}/messages/${m.id}">${m.subject ?? '(no subject)'}</a></td><td>${m.from_address}</td><td>${m.code ?? '—'}</td><td>${m.review_reasons.join(', ')}</td><td>${age(m.received_at)}</td></tr>`)}</table>`}`;
  sendHtml(response, outcome.status ?? 200, page({ title: 'Vendor messages', body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

async function renderMessage(deps: ServerDeps, response: Response, messageId: string, outcome: Outcome = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const rows = await deps.db.query<{
    id: string; from_address: string; subject: string | null; body_text: string | null; status: string; review_reasons: string[]; received_at: Date; is_late: boolean;
    rfq_vendor_id: string | null; rfq_vendor_source: string | null; sender_verified: boolean; resolution: string | null; decided_by: string | null; overridden_checks: string[];
    attachments_meta: { filename: string | null; mime_type?: string; bytes: number }[];
  }>('SELECT * FROM s4_messages WHERE tenant_id = $1 AND id = $2', [tenantId, messageId]);
  const message = rows[0];
  if (!message) return notFound(response, auth, 'vendor message');
  const [documents, checks, extraction, task, invitations, config] = await Promise.all([
    deps.db.query<{ id: string; filename: string | null; text_status: string; page_count: number | null; extracted_text: string | null; storage_path: string | null }>(
      'SELECT id, filename, text_status, page_count, extracted_text, storage_path FROM s4_message_documents WHERE tenant_id = $1 AND message_id = $2 ORDER BY created_at',
      [tenantId, message.id],
    ),
    deps.db.query<{ round: number; check_key: string; result: string; review_reason: string | null; detail: unknown }>(
      'SELECT round, check_key, result, review_reason, detail FROM s4_message_checks WHERE tenant_id = $1 AND message_id = $2 ORDER BY round, created_at, check_key',
      [tenantId, message.id],
    ),
    deps.db.query<{ validated_output: unknown }>('SELECT validated_output FROM s4_extractions WHERE tenant_id = $1 AND message_id = $2 AND schema_valid ORDER BY attempt DESC LIMIT 1', [tenantId, message.id]),
    openTaskOfMessage(deps, message.id),
    deps.db.query<{ id: string; code: string; vendor_name: string; vendor_email: string; rfq_status: string }>(
      `SELECT v.id, v.code, v.vendor_name, v.vendor_email, r.status AS rfq_status FROM s4_rfq_vendors v JOIN s4_rfqs r ON r.id = v.rfq_id
        WHERE v.tenant_id = $1 AND (r.status = 'open' OR v.id = $2) ORDER BY v.code`,
      [tenantId, message.rfq_vendor_id],
    ),
    s4ConfigOrNull(deps),
  ]);
  const proposed = invitations.find((i) => i.id === message.rfq_vendor_id);
  const act = canAct(auth) && task !== null;
  const invitationOptions = (selected: string | null) => html`<option value="">—</option>${invitations.map((i) => html`<option value="${i.id}"${i.id === selected ? html` selected` : ''}>${i.code} ${i.vendor_name} (${i.vendor_email})</option>`)}`;
  const body = html`<p><a href="${BASE}/messages">Vendor messages</a></p>
<section class="card"><p><strong>From:</strong> ${message.from_address} · <strong>Received:</strong> ${formatTime(message.received_at)}${message.is_late ? html` · <span class="urgent">after the deadline</span>` : ''}<br>
  <strong>Subject:</strong> ${message.subject ?? '(none)'}<br>
  <strong>Status:</strong> ${message.status}${message.review_reasons.length > 0 ? ` (${message.review_reasons.join(', ')})` : ''}${message.resolution ? `, ${message.resolution} by ${message.decided_by ?? ''}` : ''}<br>
  <strong>Invitation:</strong> ${proposed ? `${proposed.code} ${proposed.vendor_name}` : 'none found'}${message.rfq_vendor_source ? ` (by ${message.rfq_vendor_source}${message.sender_verified ? ', sender verified' : ', not verified'})` : ''}
  ${message.overridden_checks.length > 0 ? html`<br><strong>Recorded over failed checks:</strong> ${message.overridden_checks.join(', ')}` : ''}</p>
  <pre>${message.body_text ?? '(no text)'}</pre></section>
<section><h2>Attachments</h2>
  ${documents.length === 0 && message.attachments_meta.length === 0 ? html`<p class="muted">None.</p>` : ''}
  ${documents.map((d) => html`<details><summary>${d.filename ?? '(no name)'}: ${d.text_status}${d.page_count ? `, ${d.page_count} pages` : ''} ${d.storage_path ? html`· <a href="${BASE}/documents/${d.id}">open the original PDF</a>` : ''}</summary><pre>${d.extracted_text ?? ''}</pre></details>`)}
  ${message.attachments_meta.filter((a) => !/\.pdf$/i.test(a.filename ?? '') && a.mime_type !== 'application/pdf').map((a) => html`<p class="muted">${a.filename ?? '(no name)'} (${a.mime_type ?? ''}, ${a.bytes} bytes): not read</p>`)}
</section>
${extraction[0] ? html`<section><h2>What the model copied</h2><pre>${JSON.stringify(extraction[0].validated_output, null, 2)}</pre><p class="muted">Copies only. The checks below decide what counts.</p></section>` : ''}
<section><h2>Checks</h2>${checks.length === 0 ? html`<p class="muted">Not checked yet.</p>` : html`<table><tr><th>Round</th><th>Check</th><th>Result</th><th>Reason</th><th>Detail</th></tr>
  ${checks.map((c) => html`<tr><td>${c.round}</td><td>${c.check_key}</td><td>${c.result === 'fail' ? html`<strong>fail</strong>` : c.result}</td><td>${c.review_reason ?? ''}</td><td><span class="muted">${c.detail ? JSON.stringify(c.detail) : ''}</span></td></tr>`)}</table>`}</section>
${act ? html`<section><h2>Decide</h2><p class="muted">${task.summary}</p>
  <form method="post" action="${BASE}/messages/${message.id}/decision"><input type="hidden" name="decision" value="approve">
    <button type="submit">Record as a quote, as copied</button> <span class="muted">Only when an invitation is proposed and a total was found.</span></form>
  <form method="post" action="${BASE}/messages/${message.id}/decision"><input type="hidden" name="decision" value="edit">
    <p><label>Invitation <select name="rfq_vendor_id">${invitationOptions(message.rfq_vendor_id)}</select></label></p>
    <p><label>Total including tax, as written by the vendor (${config?.currency ?? ''}) <input name="total" size="12"></label>
    <label>Tax <select name="tax_status"><option value="">unchanged</option><option value="included">included</option><option value="excluded">excluded</option><option value="not_stated">not stated</option></select></label></p>
    <p><label>Can start <input name="available_from" size="10" placeholder="YYYY-MM-DD"></label> <label>Valid until <input name="valid_until" size="10" placeholder="YYYY-MM-DD"></label></p>
    <button type="submit">Record with these corrections</button></form>
  <form method="post" action="${BASE}/messages/${message.id}/decision"><input type="hidden" name="decision" value="reject">
    <p><label>Not a quote: <select name="reason_code">${REJECT_REASONS.map((r) => html`<option value="${r}">${r}</option>`)}</select></label>
    <label>Invitation (for vendor_declined) <select name="rfq_vendor_id">${invitationOptions(message.rfq_vendor_id)}</select></label></p>
    <p><label>Note <input name="note" size="50"></label></p>
    <button type="submit">Close without a quote</button></form>
</section>` : ''}`;
  sendHtml(response, outcome.status ?? 200, page({ title: 'Vendor message', body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

/** A decision form to the action's input: each form sends only its own fields. */
async function decisionFromForm(deps: ServerDeps, body: Record<string, unknown>): Promise<{ decision: string | undefined; payload: Record<string, unknown> }> {
  const decision = field(body, 'decision');
  const payload: Record<string, unknown> = {};
  if (decision === 'reject') {
    const reason = field(body, 'reason_code');
    if (reason) payload.reason_code = reason;
    const note = field(body, 'note');
    if (note) payload.note = note;
    const invitation = field(body, 'rfq_vendor_id');
    if (invitation && reason === 'vendor_declined') payload.rfq_vendor_id = invitation;
  }
  if (decision === 'edit') {
    const config = await s4ConfigOrNull(deps);
    const invitation = field(body, 'rfq_vendor_id');
    if (invitation) payload.rfq_vendor_id = invitation;
    const total = field(body, 'total');
    // An amount that cannot be read is sent as -1, so the action refuses it with the schema's message.
    if (total) payload.total_minor = config ? (parseFormAmount(total, config.currency) ?? -1) : -1;
    for (const name of ['tax_status', 'available_from', 'valid_until']) {
      const value = field(body, name);
      if (value) payload[name] = value;
    }
  }
  return { decision, payload };
}

function sendResult(response: Response, result: ActionResult, extra: Record<string, unknown> = {}): void {
  if (!result.ok) {
    fail(response, result.status, result.code, result.message);
    return;
  }
  response.json({ ok: true, ...extra });
}

const notice = (request: express.Request): string | null => NOTICES[typeof request.query.notice === 'string' ? request.query.notice : ''] ?? null;
const bodyOf = (request: express.Request): Record<string, unknown> => (request.body ?? {}) as Record<string, unknown>;
const param = (request: express.Request, name: string): string => String(request.params[name] ?? '');

function vendorsFromForm(body: Record<string, unknown>): { vendorId: string; email: string }[] {
  return fields(body, 'vendor').map((value) => {
    const [vendorId = '', email = ''] = value.split('|');
    return { vendorId, email };
  });
}

export function registerS4Http(app: express.Express, deps: ServerDeps): void {
  app.get(BASE, (request, response) => renderList(deps, response, { notice: notice(request) }));
  app.get(`${BASE}/new`, (request, response) => renderNew(deps, response, { notice: notice(request) }));
  app.get(`${BASE}/new/:workOrderId`, (request, response) => renderDraftForm(deps, response, param(request, 'workOrderId')));
  app.post(`${BASE}/rfqs`, async (request, response) => {
    const body = bodyOf(request);
    const result = await createDraft(deps, authOf(response), { workOrderId: field(body, 'work_order_id'), scope: field(body, 'scope'), vendors: vendorsFromForm(body) });
    if (!result.ok) return renderDraftForm(deps, response, field(body, 'work_order_id') ?? '', { status: result.status, error: result.message }, { scope: field(body, 'scope') });
    response.redirect(303, `${BASE}/rfqs/${encodeURIComponent(result.rfqId)}?notice=draft`);
  });
  app.get(`${BASE}/rfqs/:id`, (request, response) => renderRfq(deps, response, param(request, 'id'), { notice: notice(request) }));

  /** The form actions on a request or a PO: run the action, then show the page again with the outcome. */
  const rfqForm = (action: string, run: (auth: AuthContext, id: string, body: Record<string, unknown>) => Promise<ActionResult>, done: string) =>
    app.post(`${BASE}/rfqs/:id/${action}`, async (request, response) => {
      const id = param(request, 'id');
      const result = await run(authOf(response), id, bodyOf(request));
      if (!result.ok) return renderRfq(deps, response, id, { status: result.status, error: result.message });
      const to = 'poId' in result && typeof result.poId === 'string' ? `${BASE}/pos/${encodeURIComponent(result.poId)}` : `${BASE}/rfqs/${encodeURIComponent(id)}`;
      response.redirect(303, `${to}?notice=${done}`);
    });
  rfqForm('send', (auth, id, body) => sendDraft(deps, auth, id, wholeNumber(field(body, 'deadline_hours'))), 'sent');
  rfqForm('extend', (auth, id, body) => extend(deps, auth, id, wholeNumber(field(body, 'hours'))), 'extended');
  rfqForm('cancel', (auth, id, body) => cancelRequest(deps, auth, id, field(body, 'reason')), 'cancelled');
  rfqForm('close', (auth, id) => closeNotice(deps, auth, id), 'closing');
  rfqForm(
    'select',
    (auth, id, body) =>
      select(deps, auth, id, { quoteId: field(body, 'quote_id'), amount: field(body, 'amount'), taxBasis: field(body, 'tax_basis'), startDate: field(body, 'start_date'), reason: field(body, 'reason'), listVersion: field(body, 'list_version') }),
    'selected',
  );

  app.get(`${BASE}/pos/:id`, (request, response) => renderPo(deps, response, param(request, 'id'), { notice: notice(request) }));
  const poForm = (action: string, run: (auth: AuthContext, id: string, body: Record<string, unknown>) => Promise<ActionResult>, done: string) =>
    app.post(`${BASE}/pos/:id/${action}`, async (request, response) => {
      const id = param(request, 'id');
      const result = await run(authOf(response), id, bodyOf(request));
      if (!result.ok) return renderPo(deps, response, id, { status: result.status, error: result.message });
      response.redirect(303, `${BASE}/pos/${encodeURIComponent(id)}?notice=${done}`);
    });
  poForm('approve', (auth, id) => approve(deps, auth, id), 'approved');
  poForm('answer', (auth, id, body) => answer(deps, auth, id, { answer: field(body, 'answer'), note: field(body, 'note') }), 'answered');
  poForm('cancel', (auth, id, body) => cancelOrder(deps, auth, id, field(body, 'reason')), 'cancelled');
  poForm('mismatch-handled', (auth, id, body) => mismatchHandled(deps, auth, id, field(body, 'note')), 'handled');
  poForm('recheck', (auth, id) => recheckHeld(deps, auth, id), 'recheck');

  app.get(`${BASE}/messages`, (request, response) => renderQueue(deps, response, { notice: notice(request) }));
  app.get(`${BASE}/messages/:id`, (request, response) => renderMessage(deps, response, param(request, 'id'), { notice: notice(request) }));
  app.post(`${BASE}/messages/:id/decision`, async (request, response) => {
    const id = param(request, 'id');
    const result = await decideMessage(deps, authOf(response), id, await decisionFromForm(deps, bodyOf(request)));
    if (!result.ok) return renderMessage(deps, response, id, { status: result.status, error: result.message });
    response.redirect(303, `${BASE}/messages/${encodeURIComponent(id)}?notice=decided`);
  });

  // The original PDF, for staff confirming a price (design §5.1). Never served from outside the attachment folder.
  app.get(`${BASE}/documents/:id`, async (request, response) => {
    const rows = await deps.db.query<{ filename: string | null; storage_path: string | null }>('SELECT filename, storage_path FROM s4_message_documents WHERE tenant_id = $1 AND id = $2', [
      deps.config.tenantId,
      param(request, 'id'),
    ]);
    const document = rows[0];
    const root = path.resolve(deps.config.mail.attachmentDir);
    const target = document?.storage_path ? path.resolve(document.storage_path) : null;
    if (!target || !target.startsWith(root + path.sep)) return fail(response, 404, 'not_found', 'document not found');
    try {
      const bytes = await readFile(target);
      const name = (document!.filename ?? 'document.pdf').replace(/[^\w.-]+/g, '_');
      response.status(200).set({ 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"`, 'x-content-type-options': 'nosniff' }).send(bytes);
    } catch {
      fail(response, 404, 'not_found', 'the stored document is gone (retention or moved)');
    }
  });

  // The internal JSON API: the same actions as the forms (ADR-0008).
  app.get('/internal/procurement/metrics', async (_request, response) => {
    response.json({ system: S4_SYSTEM_KEY, tenant_id: deps.config.tenantId, metrics: await s4Metrics(deps.db, deps.config.tenantId) });
  });
  app.get('/internal/procurement/rfqs', async (request, response) => {
    const status = typeof request.query.status === 'string' ? request.query.status : null;
    const rows = await deps.db.query(
      `SELECT id, reference_code, status, work_order_id, request_reference, deadline_at, created_at FROM s4_rfqs WHERE tenant_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC LIMIT 200`,
      [deps.config.tenantId, status],
    );
    response.json({ system: S4_SYSTEM_KEY, rfqs: rows });
  });
  app.get('/internal/procurement/rfqs/:id', async (request, response) => {
    const rfq = await loadRfq(deps.db, deps.config.tenantId, param(request, 'id'));
    if (!rfq) return fail(response, 404, 'not_found', 'request for quotes not found');
    const quotes = await quotesOf(deps.db, deps.config.tenantId, rfq.id);
    response.json({
      system: S4_SYSTEM_KEY,
      rfq,
      invitations: await invitationsOf(deps.db, deps.config.tenantId, rfq.id),
      quotes,
      list_version: await currentListVersion(deps.db, deps.config.tenantId, rfq.id),
      clearly_cheapest: clearlyCheapest(quotes.filter((q) => q.status === 'active').map(comparable)),
      purchase_orders: await deps.db.query(
        'SELECT id, reference_code, status, rfq_vendor_id, vendor_email, amount_minor, currency, sent_at FROM s4_purchase_orders WHERE tenant_id = $1 AND rfq_id = $2 ORDER BY created_at',
        [deps.config.tenantId, rfq.id],
      ),
    });
  });
  // What the "Request quotes" page offers, without the S1 description (it may hold the tenant's words).
  app.get('/internal/procurement/work-orders', async (_request, response) => {
    const [orders, existing] = await Promise.all([
      readOpenWorkOrders(deps.db, deps.config.tenantId),
      deps.db.query<{ id: string; work_order_id: string }>(`SELECT id, work_order_id FROM s4_rfqs WHERE tenant_id = $1 AND status <> 'cancelled'`, [deps.config.tenantId]),
    ]);
    response.json({
      system: S4_SYSTEM_KEY,
      work_orders: orders.map((o) => {
        const eligible = quoteEligibility(o);
        return {
          work_order_id: o.work_order_id,
          reference_code: o.reference_code,
          issue_category: o.issue_category,
          urgency: o.urgency,
          eligible: eligible.ok,
          reason: eligible.ok ? null : eligible.reason,
          rfq_id: existing.find((r) => r.work_order_id === o.work_order_id)?.id ?? null,
        };
      }),
    });
  });
  app.get('/internal/procurement/vendors', async (_request, response) => {
    const vendors = await readVendors(deps.db, deps.config.tenantId, { activeOnly: true });
    response.json({ system: S4_SYSTEM_KEY, vendors: vendors.filter((v) => v.emails.length > 0).map((v) => ({ vendor_id: v.vendor_id, name: v.name, emails: v.emails })) });
  });
  app.post('/internal/procurement/rfqs', async (request, response) => {
    const body = bodyOf(request) as { work_order_id?: string; scope?: string; vendors?: { vendor_id?: string; email?: string }[] };
    const vendors = Array.isArray(body.vendors) ? body.vendors.map((v) => ({ vendorId: String(v.vendor_id ?? ''), email: String(v.email ?? '') })) : [];
    const result = await createDraft(deps, authOf(response), { workOrderId: body.work_order_id, scope: body.scope, vendors });
    sendResult(response, result, result.ok ? { rfq_id: result.rfqId, code: result.code } : {});
  });
  const json = (route: string, run: (auth: AuthContext, id: string, body: Record<string, unknown>) => Promise<ActionResult>) =>
    app.post(route, async (request, response) => {
      const result = await run(authOf(response), param(request, 'id'), bodyOf(request));
      const { ok: _ok, ...extra } = result as Record<string, unknown>;
      sendResult(response, result, result.ok ? extra : {});
    });
  const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined);
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);
  json('/internal/procurement/rfqs/:id/send', (auth, id, body) => sendDraft(deps, auth, id, number(body.deadline_hours)));
  json('/internal/procurement/rfqs/:id/extend', (auth, id, body) => extend(deps, auth, id, number(body.hours)));
  json('/internal/procurement/rfqs/:id/cancel', (auth, id, body) => cancelRequest(deps, auth, id, text(body.reason)));
  json('/internal/procurement/rfqs/:id/close', (auth, id) => closeNotice(deps, auth, id));
  json('/internal/procurement/rfqs/:id/select', (auth, id, body) =>
    select(deps, auth, id, {
      quoteId: text(body.quote_id),
      amountMinor: number(body.amount_minor) ?? null,
      taxBasis: text(body.tax_basis),
      startDate: text(body.start_date),
      reason: text(body.reason),
      listVersion: text(body.list_version),
    }),
  );
  json('/internal/procurement/pos/:id/approve', (auth, id) => approve(deps, auth, id));
  json('/internal/procurement/pos/:id/answer', (auth, id, body) => answer(deps, auth, id, { answer: text(body.answer), note: text(body.note) }));
  json('/internal/procurement/pos/:id/cancel', (auth, id, body) => cancelOrder(deps, auth, id, text(body.reason)));
  json('/internal/procurement/pos/:id/mismatch-handled', (auth, id, body) => mismatchHandled(deps, auth, id, text(body.note)));
  json('/internal/procurement/pos/:id/recheck', (auth, id) => recheckHeld(deps, auth, id));
  json('/internal/procurement/messages/:id/decision', (auth, id, body) => decideMessage(deps, auth, id, body));
}

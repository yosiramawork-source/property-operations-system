import type express from 'express';
import type { Response } from 'express';
import type { AuthContext } from '../../../platform/http/auth.ts';
import { formatTime, html, page, sendHtml, type SafeHtml } from '../../../platform/http/html.ts';
import { authOf, fail, type ServerDeps } from '../../../platform/http/server.ts';
import { expireOverdue } from '../../../platform/hitl/service.ts';
import { loadS3Config } from '../domain/config.ts';
import { canMoveLead, LEAD_STATUSES, LOST_REASONS, NOT_A_LEAD_REASONS, type LeadStatus } from '../domain/lead-status.ts';
import { formatDate, formatMoney, type ListingSnapshot } from '../domain/templates.ts';
import { s3Metrics } from '../report.ts';
import { S3_SYSTEM_KEY } from '../system-key.ts';
import { addLeadNote, canAct, changeLeadStatus, decideInquiry, openTaskOfInquiry } from './actions.ts';

/**
 * The leasing pages (S3 design §10–§11), ADR-0008: rendered on the server, no
 * script, every value escaped (subjects, names and bodies are written by
 * outsiders). Each form calls the same action as the JSON API under
 * /internal/leasing.
 */

const NOTICES: Record<string, string> = {
  decided: 'Decision saved. The worker continues this email on its next pass.',
  status: 'Status changed.',
  note: 'Note added.',
};

function field(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function age(date: Date): string {
  const hours = (Date.now() - new Date(date).getTime()) / 3_600_000;
  return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} d`;
}

type Outcome = { status?: number; notice?: string | null; error?: string | null };

async function contactAlertHours(deps: ServerDeps): Promise<number | null> {
  try {
    return (await loadS3Config(deps.db, deps.config.tenantId)).contactAlertHours;
  } catch {
    return null;
  }
}

async function renderLeads(deps: ServerDeps, response: Response, outcome: Outcome = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  await expireOverdue(deps.db);
  const alertHours = await contactAlertHours(deps);
  type LeadRow = { id: string; reference_code: string; status: string; contact_name: string | null; contact_email: string | null; first_channel: string; created_at: Date; last_activity: Date; inquiries: number };
  const leadColumns = `l.id, l.reference_code, l.status, l.contact_name, l.contact_email, l.first_channel, l.created_at,
    GREATEST(l.last_inquiry_at, l.updated_at) AS last_activity,
    (SELECT count(*)::int FROM s3_inquiries i WHERE i.lead_id = l.id) AS inquiries`;
  const [review, fresh, others] = await Promise.all([
    deps.db.query<{ id: string; subject: string | null; from_address: string; channel: string; review_reasons: string[]; received_at: Date; redirect_sent_at: Date | null }>(
      `SELECT id, subject, from_address, channel, review_reasons, received_at, redirect_sent_at
         FROM s3_inquiries WHERE tenant_id = $1 AND status = 'needs_review' ORDER BY received_at`,
      [tenantId],
    ),
    deps.db.query<LeadRow>(`SELECT ${leadColumns} FROM s3_leads l WHERE l.tenant_id = $1 AND l.status = 'new' ORDER BY l.created_at`, [tenantId]),
    deps.db.query<LeadRow>(`SELECT ${leadColumns} FROM s3_leads l WHERE l.tenant_id = $1 AND l.status <> 'new' ORDER BY GREATEST(l.last_inquiry_at, l.updated_at) DESC LIMIT 100`, [tenantId]),
  ]);
  const overdue = (lead: LeadRow): boolean => alertHours !== null && Date.now() - new Date(lead.created_at).getTime() > alertHours * 3_600_000;
  const leadRow = (lead: LeadRow): SafeHtml => html`<tr>
    <td><a href="/ui/leads/${lead.id}">${lead.reference_code}</a></td>
    <td>${lead.contact_name ?? '—'}<br><span class="muted">${lead.contact_email ?? 'no reply address'}</span></td>
    <td>${lead.first_channel}</td><td>${lead.inquiries}</td>
    <td>${lead.status === 'new' && overdue(lead) ? html`<span class="urgent">${age(lead.created_at)}, not contacted</span>` : age(lead.created_at)}</td>
    <td>${lead.status}</td></tr>`;

  const body = html`
${alertHours === null ? html`<p class="error">S3 is not enabled for this tenant, or its configuration is invalid (alert s3_config_invalid).</p>` : ''}
<section>
  <h2>Needs review (${review.length})</h2>
  <p class="muted">Emails that are not, or not surely, a rental enquiry. Nothing here was answered, except the repair redirect where shown.</p>
  ${review.length === 0
    ? html`<p class="muted">Nothing is waiting.</p>`
    : html`<table><tr><th>Subject</th><th>From</th><th>Why</th><th>Redirect</th><th>Waiting</th></tr>
      ${review.map((i) => html`<tr><td><a href="/ui/leads/inquiries/${i.id}">${i.subject ?? '(no subject)'}</a></td><td>${i.from_address} <span class="muted">${i.channel}</span></td>
        <td>${i.review_reasons.join(', ')}</td><td>${i.redirect_sent_at ? 'sent' : '—'}</td><td>${age(i.received_at)}</td></tr>`)}</table>`}
</section>
<section>
  <h2>New leads (${fresh.length})</h2>
  <p class="muted">Oldest first. Marked when older than ${alertHours ?? '?'} hours without contact. Contact the person outside the system, then change the status.</p>
  ${fresh.length === 0 ? html`<p class="muted">No new lead.</p>` : html`<table><tr><th>Lead</th><th>Contact</th><th>Channel</th><th>Emails</th><th>Age</th><th>Status</th></tr>${fresh.map(leadRow)}</table>`}
</section>
<section>
  <h2>Other leads</h2>
  ${others.length === 0 ? html`<p class="muted">None yet.</p>` : html`<table><tr><th>Lead</th><th>Contact</th><th>Channel</th><th>Emails</th><th>Age</th><th>Status</th></tr>${others.map(leadRow)}</table>`}
  <p class="muted">Lead numbers in a simulation are moved by the owner during tests, not by a market.</p>
</section>`;
  sendHtml(response, outcome.status ?? 200, page({ title: 'Leasing', body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

function snapshotText(snapshot: ListingSnapshot | null): string {
  if (!snapshot) return '—';
  return `${snapshot.listing_code}: ${snapshot.label} ${snapshot.unit_reference}, ${formatMoney(snapshot.rent_minor, snapshot.currency)}, from ${formatDate(snapshot.available_from)} (as of ${formatDate(snapshot.imported_at)})`;
}

async function renderLead(deps: ServerDeps, response: Response, leadId: string, outcome: Outcome = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const leads = await deps.db.query<{
    id: string; reference_code: string; status: LeadStatus; contact_name: string | null; contact_email: string | null; contact_email_source: string | null;
    contact_phone: string | null; first_channel: string; portal_key: string | null; lost_reason: string | null; lost_note: string | null; duplicate_of: string | null;
    previous_lead_id: string | null; created_at: Date; first_response_at: Date | null; first_contact_at: Date | null; closed_at: Date | null;
  }>('SELECT * FROM s3_leads WHERE tenant_id = $1 AND id = $2', [tenantId, leadId]);
  const lead = leads[0];
  if (!lead) {
    sendHtml(response, 404, page({ title: 'Not found', operator: auth, error: 'This lead does not exist.', body: html`<p><a href="/ui/leads">Back to leasing</a></p>` }));
    return;
  }
  const [inquiries, notifications, timeline] = await Promise.all([
    deps.db.query<{ id: string; subject: string | null; body_text: string | null; channel: string; from_address: string; reply_target: string | null; listing_match: string | null; listing_snapshot: ListingSnapshot | null; same_person_hints: { lead_id: string; signal: string }[]; received_at: Date; lead_link_reason: string | null; attachments_meta: { filename: string | null; bytes: number }[]; contact_email_as_written: string | null }>(
      `SELECT id, subject, body_text, channel, from_address, reply_target, listing_match, listing_snapshot, same_person_hints, received_at, lead_link_reason, attachments_meta, contact_email_as_written
         FROM s3_inquiries WHERE tenant_id = $1 AND lead_id = $2 ORDER BY received_at`,
      [tenantId, leadId],
    ),
    deps.db.query<{ template_key: string; to_ref: string; status: string; sent_at: Date | null; created_at: Date }>(
      'SELECT template_key, to_ref, status, sent_at, created_at FROM s3_notifications WHERE tenant_id = $1 AND lead_id = $2 ORDER BY created_at',
      [tenantId, leadId],
    ),
    deps.db.query<{ event_type: string; actor_type: string; actor_id: string | null; reason: string | null; payload: { note?: string; reasons?: string[] } | null; created_at: Date }>(
      // An event from before the lead existed (received, checked, review_opened) names only the email.
      `SELECT event_type, actor_type, actor_id, reason, payload, created_at FROM s3_lead_events
        WHERE tenant_id = $1 AND (lead_id = $2 OR inquiry_id IN (SELECT id FROM s3_inquiries WHERE tenant_id = $1 AND lead_id = $2))
        ORDER BY created_at, id`,
      [tenantId, leadId],
    ),
  ]);
  const hints = inquiries.flatMap((i) => i.same_person_hints);
  const choices = LEAD_STATUSES.filter((status) => canMoveLead(lead.status, status));

  const forms = canAct(auth) && choices.length > 0
    ? html`<section><h2>Change status</h2>
      <form method="post" action="/ui/leads/${lead.id}/status">
        <label for="status">New status</label>
        <select id="status" name="status">${choices.map((s) => html`<option value="${s}">${s}</option>`)}</select>
        <label for="lost_reason">Reason (only for lost)</label>
        <select id="lost_reason" name="lost_reason"><option value="">—</option>${LOST_REASONS.map((r) => html`<option value="${r}">${r}</option>`)}</select>
        <label for="duplicate_of">Other lead (only for duplicate)</label><input id="duplicate_of" name="duplicate_of" placeholder="LD-2026-0001">
        <label for="note">Note (required for lost)</label><textarea id="note" name="note" rows="2" cols="60"></textarea>
        <p class="muted">Statuses only move forward. Notes describe what happened, never the person's private circumstances.</p>
        <button type="submit">Save status</button>
      </form></section>
      <section><h2>Add a note</h2><form method="post" action="/ui/leads/${lead.id}/notes">
        <textarea name="note" rows="2" cols="60" aria-label="note"></textarea><button type="submit">Add note</button></form></section>`
    : '';

  const body = html`
<p><a href="/ui/leads">← Leasing</a></p>
<section><table>
  <tr><th>Status</th><td>${lead.status}${lead.lost_reason ? html` <span class="muted">(${lead.lost_reason}: ${lead.lost_note ?? ''})</span>` : ''}</td></tr>
  <tr><th>Contact</th><td>${lead.contact_name ?? '—'} · ${lead.contact_email ?? html`<span class="muted">no verified reply address</span>`} <span class="muted">${lead.contact_email_source ?? ''}</span> · ${lead.contact_phone ?? ''}</td></tr>
  <tr><th>Channel</th><td>${lead.first_channel}${lead.portal_key ? ` (${lead.portal_key})` : ''}</td></tr>
  <tr><th>Created / first reply / first contact</th><td>${formatTime(lead.created_at)} / ${formatTime(lead.first_response_at)} / ${formatTime(lead.first_contact_at)}</td></tr>
  ${lead.previous_lead_id ? html`<tr><th>Earlier lead</th><td><a href="/ui/leads/${lead.previous_lead_id}">${lead.previous_lead_id}</a></td></tr>` : ''}
  ${lead.duplicate_of ? html`<tr><th>Duplicate of</th><td><a href="/ui/leads/${lead.duplicate_of}">${lead.duplicate_of}</a></td></tr>` : ''}
  ${hints.length > 0 ? html`<tr><th>Maybe the same person</th><td>${hints.map((hint) => html`<a href="/ui/leads/${hint.lead_id}">${hint.lead_id}</a> (${hint.signal}) `)} <span class="muted">a hint only; never merged automatically</span></td></tr>` : ''}
</table></section>
${forms}
<section><h2>Emails (${inquiries.length})</h2>
${inquiries.map((i) => html`<h3><a href="/ui/leads/inquiries/${i.id}">${i.subject ?? '(no subject)'}</a> <span class="muted">${formatTime(i.received_at)} · ${i.channel} · ${i.from_address} · ${i.lead_link_reason ?? ''}</span></h3>
  <p>Unit: ${i.listing_match ?? '—'} · facts used: ${snapshotText(i.listing_snapshot)}</p>
  ${i.contact_email_as_written && i.contact_email_as_written !== i.reply_target ? html`<p class="muted">Address written in the email (not verified, never used by the system): ${i.contact_email_as_written}</p>` : ''}
  ${i.attachments_meta.length > 0 ? html`<p class="muted">Attachments (not stored; see the mailbox): ${i.attachments_meta.map((a) => `${a.filename ?? '(unnamed)'} (${a.bytes} bytes)`).join(', ')}</p>` : ''}
  <pre>${(i.body_text ?? '(text removed after the retention period)').slice(0, 10_000)}</pre>`)}
</section>
<section><h2>Replies</h2>
${notifications.length === 0 ? html`<p class="muted">No reply was sent.</p>` : html`<table><tr><th>Template</th><th>To</th><th>Status</th><th>Sent</th></tr>
  ${notifications.map((n) => html`<tr><td>${n.template_key}</td><td>${n.to_ref}</td><td>${n.status}</td><td>${formatTime(n.sent_at)}</td></tr>`)}</table>`}
</section>
<section><h2>Timeline</h2>
<table><tr><th>When</th><th>What</th><th>Who</th><th>Reason</th></tr>
${timeline.map((t) => html`<tr><td>${formatTime(t.created_at)}</td><td>${t.event_type}</td><td>${t.actor_type}${t.actor_id ? ` (${t.actor_id})` : ''}</td><td>${timelineReason(t)}${t.payload?.note ? html`<br>${t.payload.note}` : ''}</td></tr>`)}</table>
</section>`;
  sendHtml(response, outcome.status ?? 200, page({ title: `Lead ${lead.reference_code}`, body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

/** S3's own reasons for a review: rows from before 15 December 2026 hold the platform's reason in `reason`. */
function timelineReason(event: { event_type: string; reason: string | null; payload: { reasons?: string[] } | null }): string {
  const own = event.event_type === 'review_opened' ? event.payload?.reasons : undefined;
  return own && own.length > 0 ? own.join(', ') : (event.reason ?? '');
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

async function renderInquiry(deps: ServerDeps, response: Response, inquiryId: string, outcome: Outcome = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const rows = await deps.db.query<{
    id: string; subject: string | null; body_text: string | null; channel: string; portal_key: string | null; from_address: string; reply_to_addresses: string[];
    reply_target: string | null; kind: string | null; listing_match: string | null; listing_snapshot: ListingSnapshot | null; status: string; review_reasons: string[];
    lead_id: string | null; not_a_lead_reason: string | null; not_a_lead_note: string | null; redirect_sent_at: Date | null; received_at: Date;
    contact_name_as_written: string | null; contact_phone_as_written: string | null; contact_email_as_written: string | null; attachments_meta: { filename: string | null; bytes: number }[];
  }>('SELECT * FROM s3_inquiries WHERE tenant_id = $1 AND id = $2', [tenantId, inquiryId]);
  const inquiry = rows[0];
  if (!inquiry) {
    sendHtml(response, 404, page({ title: 'Not found', operator: auth, error: 'This email does not exist.', body: html`<p><a href="/ui/leads">Back to leasing</a></p>` }));
    return;
  }
  const [checks, task, listed] = await Promise.all([
    deps.db.query<{ round: number; check_key: string; result: string; outcome: string | null; review_reason: string | null; detail: unknown }>(
      `SELECT round, check_key, result, outcome, review_reason, detail FROM s3_inquiry_checks
        WHERE tenant_id = $1 AND inquiry_id = $2 AND round = (SELECT MAX(round) FROM s3_inquiry_checks WHERE inquiry_id = $2) ORDER BY created_at, check_key`,
      [tenantId, inquiryId],
    ),
    openTaskOfInquiry(deps, inquiryId),
    deps.db.query<{ id: string; listing_code: string; unit_reference: string; property_snapshot: { label: string } }>(
      `SELECT id, listing_code, unit_reference, property_snapshot FROM s3_listings WHERE tenant_id = $1 AND status = 'listed' ORDER BY listing_code`,
      [tenantId],
    ),
  ]);
  const written = [...new Set([inquiry.from_address, ...inquiry.reply_to_addresses, ...((`${inquiry.subject ?? ''}\n${inquiry.body_text ?? ''}`.match(EMAIL) ?? []).map((a) => a.toLowerCase()))])];

  const forms = task && canAct(auth)
    ? html`<section><h2>Decide</h2>
  <p>Open task: <strong>${task.reason}</strong>, expires ${formatTime(task.expires_at)}. ${task.summary}</p>
  <form method="post" action="/ui/leads/inquiries/${inquiry.id}/decision"><input type="hidden" name="decision" value="approve">
    <h3>Approve: this is a rental enquiry</h3><p class="muted">The lead is recorded and the reply goes out with the checks as they are.</p>
    <button type="submit">Approve</button></form>
  <form method="post" action="/ui/leads/inquiries/${inquiry.id}/decision"><input type="hidden" name="decision" value="edit">
    <h3>Correct, then treat as a rental enquiry</h3>
    <label for="listing_id">Unit (listed units only)</label>
    <select id="listing_id" name="listing_id"><option value="">— keep —</option>${listed.map((l) => html`<option value="${l.id}">${l.listing_code} · ${l.property_snapshot.label} ${l.unit_reference}</option>`)}</select>
    <label for="contact_name">Contact name</label><input id="contact_name" name="contact_name" value="${inquiry.contact_name_as_written ?? ''}">
    <label for="reply_address">Reply address (only one written in this email)</label>
    <select id="reply_address" name="reply_address"><option value="">— keep —</option>${written.map((a) => html`<option value="${a}">${a}</option>`)}</select>
    <button type="submit">Correct and continue</button></form>
  <form method="post" action="/ui/leads/inquiries/${inquiry.id}/decision"><input type="hidden" name="decision" value="reject">
    <h3>Not a lead</h3>
    <label for="reason_code">Reason</label><select id="reason_code" name="reason_code">${NOT_A_LEAD_REASONS.map((r) => html`<option value="${r}">${r}</option>`)}</select>
    <label for="note">Note (required)</label><textarea id="note" name="note" rows="2" cols="60"></textarea>
    <button type="submit">Not a lead</button></form>
</section>`
    : '';

  const body = html`
<p><a href="/ui/leads">← Leasing</a>${inquiry.lead_id ? html` · <a href="/ui/leads/${inquiry.lead_id}">its lead</a>` : ''}</p>
<section><table>
  <tr><th>Status</th><td>${inquiry.status}${inquiry.review_reasons.length > 0 ? html` <span class="muted">(${inquiry.review_reasons.join(', ')})</span>` : ''}${inquiry.not_a_lead_reason ? html` · ${inquiry.not_a_lead_reason}: ${inquiry.not_a_lead_note ?? ''}` : ''}</td></tr>
  <tr><th>Channel / from</th><td>${inquiry.channel}${inquiry.portal_key ? ` (${inquiry.portal_key})` : ''} · ${inquiry.from_address}${inquiry.reply_to_addresses.length > 0 ? ` · Reply-To ${inquiry.reply_to_addresses.join(', ')}` : ''}</td></tr>
  <tr><th>Reply address</th><td>${inquiry.reply_target ?? html`<span class="muted">none: no automatic reply</span>`}</td></tr>
  <tr><th>Kind (model)</th><td>${inquiry.kind ?? '—'}</td></tr>
  <tr><th>Unit</th><td>${inquiry.listing_match ?? '—'} · ${snapshotText(inquiry.listing_snapshot)}</td></tr>
  <tr><th>Redirect to maintenance</th><td>${inquiry.redirect_sent_at ? formatTime(inquiry.redirect_sent_at) : '—'}</td></tr>
  <tr><th>As written</th><td>${[inquiry.contact_name_as_written, inquiry.contact_phone_as_written, inquiry.contact_email_as_written].filter(Boolean).join(' · ') || '—'}</td></tr>
</table></section>
${forms}
<section><h2>Email</h2><p><strong>${inquiry.subject ?? '(no subject)'}</strong> <span class="muted">${formatTime(inquiry.received_at)}</span></p>
  ${inquiry.attachments_meta.length > 0 ? html`<p class="muted">Attachments (not stored; see the mailbox): ${inquiry.attachments_meta.map((a) => `${a.filename ?? '(unnamed)'} (${a.bytes} bytes)`).join(', ')}</p>` : ''}
  <pre>${(inquiry.body_text ?? '(text removed after the retention period)').slice(0, 20_000)}</pre></section>
<section><h2>Checks${checks[0] ? ` (round ${checks[0].round})` : ''}</h2>
${checks.length === 0 ? html`<p class="muted">Not checked yet.</p>` : html`<table><tr><th>Check</th><th>Result</th><th>Outcome</th><th>Reason</th><th>Detail</th></tr>
  ${checks.map((c) => html`<tr><td>${c.check_key}</td><td>${c.result === 'fail' ? html`<strong>fail</strong>` : c.result}</td><td>${c.outcome ?? ''}</td><td>${c.review_reason ?? ''}</td><td><span class="muted">${c.detail ? JSON.stringify(c.detail) : ''}</span></td></tr>`)}</table>`}
</section>`;
  sendHtml(response, outcome.status ?? 200, page({ title: 'Leasing email', body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

function decisionFromForm(body: Record<string, unknown>): { decision: string | undefined; payload: Record<string, unknown> } {
  const decision = field(body, 'decision');
  const payload: Record<string, unknown> = {};
  // Each form sends only its own fields.
  const names = decision === 'reject' ? ['reason_code', 'note'] : decision === 'edit' ? ['listing_id', 'contact_name', 'reply_address'] : [];
  for (const name of names) {
    const value = field(body, name);
    if (value) payload[name] = value;
  }
  return { decision, payload };
}

function sendResult(response: Response, result: { ok: true } | { ok: false; status: number; code: string; message: string }, extra: Record<string, unknown> = {}): void {
  if (!result.ok) {
    fail(response, result.status, result.code, result.message);
    return;
  }
  response.json({ ok: true, ...extra });
}

export function registerS3Http(app: express.Express, deps: ServerDeps): void {
  app.get('/ui/leads', (request, response) => {
    const code = typeof request.query.notice === 'string' ? request.query.notice : '';
    return renderLeads(deps, response, { notice: NOTICES[code] ?? null });
  });
  app.get('/ui/leads/inquiries/:id', (request, response) => {
    const code = typeof request.query.notice === 'string' ? request.query.notice : '';
    return renderInquiry(deps, response, request.params.id, { notice: NOTICES[code] ?? null });
  });
  app.post('/ui/leads/inquiries/:id/decision', async (request, response) => {
    const result = await decideInquiry(deps, authOf(response), request.params.id, decisionFromForm((request.body ?? {}) as Record<string, unknown>));
    if (!result.ok) return renderInquiry(deps, response, request.params.id, { status: result.status, error: result.message });
    response.redirect(303, `/ui/leads/inquiries/${encodeURIComponent(request.params.id)}?notice=decided`);
  });
  app.get('/ui/leads/:id', (request, response) => {
    const code = typeof request.query.notice === 'string' ? request.query.notice : '';
    return renderLead(deps, response, request.params.id, { notice: NOTICES[code] ?? null });
  });
  app.post('/ui/leads/:id/status', async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const result = await changeLeadStatus(deps, authOf(response), request.params.id, {
      status: field(body, 'status'),
      lostReason: field(body, 'lost_reason'),
      note: field(body, 'note'),
      duplicateOf: field(body, 'duplicate_of'),
    });
    if (!result.ok) return renderLead(deps, response, request.params.id, { status: result.status, error: result.message });
    response.redirect(303, `/ui/leads/${encodeURIComponent(request.params.id)}?notice=status`);
  });
  app.post('/ui/leads/:id/notes', async (request, response) => {
    const result = await addLeadNote(deps, authOf(response), request.params.id, field((request.body ?? {}) as Record<string, unknown>, 'note'));
    if (!result.ok) return renderLead(deps, response, request.params.id, { status: result.status, error: result.message });
    response.redirect(303, `/ui/leads/${encodeURIComponent(request.params.id)}?notice=note`);
  });

  // The internal JSON API: the same actions as the forms (ADR-0008).
  app.get('/internal/leasing/metrics', async (_request, response) => {
    response.json({ system: S3_SYSTEM_KEY, metrics: await s3Metrics(deps.db, deps.config.tenantId) });
  });
  app.get('/internal/leasing/leads', async (request, response) => {
    const status = typeof request.query.status === 'string' ? request.query.status : null;
    const rows = await deps.db.query(
      `SELECT id, reference_code, status, contact_email, first_channel, created_at, first_response_at, first_contact_at
         FROM s3_leads WHERE tenant_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC LIMIT 200`,
      [deps.config.tenantId, status],
    );
    response.json({ system: S3_SYSTEM_KEY, leads: rows });
  });
  app.post('/internal/leasing/inquiries/:id/decision', async (request, response) => {
    const result = await decideInquiry(deps, authOf(response), request.params.id, request.body ?? {});
    sendResult(response, result, result.ok ? { resumed: result.resumed } : {});
  });
  app.post('/internal/leasing/leads/:id/status', async (request, response) => {
    const body = (request.body ?? {}) as Record<string, string | undefined>;
    const result = await changeLeadStatus(deps, authOf(response), request.params.id, { status: body.status, lostReason: body.lost_reason, note: body.note, duplicateOf: body.duplicate_of });
    sendResult(response, result, result.ok ? { status: result.status } : {});
  });
  app.post('/internal/leasing/leads/:id/notes', async (request, response) => {
    const body = (request.body ?? {}) as Record<string, string | undefined>;
    sendResult(response, await addLeadNote(deps, authOf(response), request.params.id, body.note));
  });
}

export type { AuthContext };

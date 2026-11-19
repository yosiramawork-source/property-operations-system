import type express from 'express';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../../platform/http/auth.ts';
import { formatTime, html, page, sendHtml, type SafeHtml } from '../../../platform/http/html.ts';
import { authOf, type ServerDeps } from '../../../platform/http/server.ts';
import { expireOverdue } from '../../../platform/hitl/service.ts';
import { ISSUE_CATEGORIES, URGENCIES } from '../domain/extraction-schema.ts';
import type { RequestStatus } from '../domain/status.ts';
import { assignRequest, closeRequest, decideHitl } from './actions.ts';

/**
 * T-E1, ADR-0008: the coordinator's pages. Server-rendered, no script, every
 * value escaped. Each form posts to a route that calls the same actions as the
 * JSON API, so a page can never do something the API would refuse.
 */

const STATUSES: readonly RequestStatus[] = [
  'new', 'needs_info', 'triage_ready', 'awaiting_assignment', 'assigned',
  'in_progress', 'resolved', 'closed', 'duplicate', 'rejected', 'cancelled',
];

const NOTICES: Record<string, string> = {
  decided: 'Decision saved. The worker continues this request on its next pass.',
  assigned: 'Work assigned.',
  closed: 'Request closed.',
};

const canAct = (auth: AuthContext): boolean => auth.role !== 'property_manager';

function urgencyCell(urgency: string | null): SafeHtml {
  if (urgency === 'emergency') return html`<span class="emergency">emergency</span>`;
  if (urgency === 'urgent') return html`<span class="urgent">urgent</span>`;
  return html`${urgency ?? '—'}`;
}

function options(values: readonly string[], selected: string | null, blank: string): SafeHtml {
  return html`<option value="">${blank}</option>${values.map(
    (value) => html`<option value="${value}"${value === selected ? html` selected` : ''}>${value}</option>`,
  )}`;
}

async function renderQueue(deps: ServerDeps, request: Request, response: Response): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const status = typeof request.query.status === 'string' && (STATUSES as readonly string[]).includes(request.query.status)
    ? request.query.status
    : null;

  await expireOverdue(deps.db);
  const tasks = await deps.db.query<{
    id: string; reason: string; summary: string; created_at: Date; expires_at: Date;
    request_id: string | null; reference_code: string | null; urgency: string | null;
  }>(
    `SELECT h.id, h.reason, h.summary, h.created_at, h.expires_at,
            r.id AS request_id, r.reference_code, r.urgency
       FROM hitl_tasks h
       -- Only S1's tasks: other systems share hitl_tasks (ADR-0011).
       JOIN workflow_runs wr ON wr.id = h.run_id AND wr.system_key = 's1-maintenance'
       -- A task can belong to the request's first run or to a reply's run (migration 009).
       LEFT JOIN s1_run_requests rr ON rr.tenant_id = h.tenant_id AND rr.run_id = h.run_id
       LEFT JOIN s1_requests r ON r.tenant_id = h.tenant_id AND r.id = rr.request_id
      WHERE h.tenant_id = $1 AND h.decision IS NULL AND h.decided_at IS NULL
      ORDER BY (r.urgency = 'emergency') DESC NULLS LAST, h.created_at`,
    [tenantId],
  );
  const requests = await deps.db.query<{
    id: string; reference_code: string; status: string; urgency: string | null; issue_category: string | null;
    label: string | null; unit_reference: string | null; opened_at: Date;
  }>(
    `SELECT r.id, r.reference_code, r.status, r.urgency, r.issue_category, p.label, r.unit_reference, r.opened_at
       FROM s1_requests r
       LEFT JOIN s1_properties p ON p.tenant_id = r.tenant_id AND p.id = r.property_id
      WHERE r.tenant_id = $1 AND ($2::text IS NULL OR r.status = $2)
      ORDER BY r.opened_at DESC
      LIMIT 100`,
    [tenantId, status],
  );

  const filters = html`<p>Status: ${[null, ...STATUSES].map((value) =>
    value === status
      ? html`<strong>${value ?? 'all'}</strong> `
      : html`<a href="/ui${value ? `?status=${value}` : ''}">${value ?? 'all'}</a> `,
  )}</p>`;

  const body = html`
<section>
  <h2>Needs a decision (${tasks.length})</h2>
  ${tasks.length === 0
    ? html`<p class="muted">Nothing is waiting for a person.</p>`
    : html`<table>
      <tr><th>Request</th><th>Urgency</th><th>Reason</th><th>Summary</th><th>Waiting since</th><th>Expires</th></tr>
      ${tasks.map((task) => html`<tr>
        <td>${task.request_id ? html`<a href="/ui/requests/${task.request_id}">${task.reference_code}</a>` : html`<span class="muted">no request</span>`}</td>
        <td>${urgencyCell(task.urgency)}</td>
        <td>${task.reason}</td>
        <td>${task.summary}</td>
        <td>${formatTime(task.created_at)}</td>
        <td>${formatTime(task.expires_at)}</td>
      </tr>`)}
    </table>`}
</section>
<section>
  <h2>Requests</h2>
  ${filters}
  ${requests.length === 0
    ? html`<p class="muted">No requests${status ? html` with status ${status}` : ''}.</p>`
    : html`<table>
      <tr><th>Request</th><th>Status</th><th>Urgency</th><th>Category</th><th>Property</th><th>Unit</th><th>Opened</th></tr>
      ${requests.map((row) => html`<tr>
        <td><a href="/ui/requests/${row.id}">${row.reference_code}</a></td>
        <td>${row.status}</td>
        <td>${urgencyCell(row.urgency)}</td>
        <td>${row.issue_category ?? '—'}</td>
        <td>${row.label ?? '—'}</td>
        <td>${row.unit_reference ?? '—'}</td>
        <td>${formatTime(row.opened_at)}</td>
      </tr>`)}
    </table>`}
</section>`;

  sendHtml(response, 200, page({ title: 'Queue', body, operator: auth }));
}

async function renderDetail(
  deps: ServerDeps,
  response: Response,
  requestId: string,
  outcome: { status: number; notice?: string | null; error?: string | null },
): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);

  const rows = await deps.db.query<{
    id: string; run_id: string | null; reference_code: string; status: RequestStatus; urgency: string | null;
    urgency_source: string | null; issue_category: string | null; property_id: string | null; unit_reference: string | null;
    description_raw: string; opened_at: Date; first_response_at: Date | null; closed_at: Date | null;
    label: string | null; reporter_email: string | null;
  }>(
    `SELECT r.id, r.run_id, r.reference_code, r.status, r.urgency, r.urgency_source, r.issue_category,
            r.property_id, r.unit_reference, r.description_raw, r.opened_at, r.first_response_at, r.closed_at,
            p.label, c.email AS reporter_email
       FROM s1_requests r
       LEFT JOIN s1_properties p ON p.tenant_id = r.tenant_id AND p.id = r.property_id
       LEFT JOIN s1_contacts c ON c.tenant_id = r.tenant_id AND c.id = r.reporter_contact_id
      WHERE r.tenant_id = $1 AND r.id = $2`,
    [tenantId, requestId],
  );
  const req = rows[0];
  if (!req) {
    sendHtml(response, 404, page({ title: 'Not found', operator: auth, error: 'This request does not exist.', body: html`<p><a href="/ui">Back to the queue</a></p>` }));
    return;
  }

  const [timeline, extractions, notifications, workOrders, tasks, properties] = await Promise.all([
    deps.db.query<{ event_type: string; actor_type: string; actor_id: string | null; reason: string | null; created_at: Date }>(
      `SELECT event_type, actor_type, actor_id, reason, created_at FROM s1_request_events
        WHERE tenant_id = $1 AND request_id = $2 ORDER BY created_at, id`,
      [tenantId, req.id],
    ),
    deps.db.query<{ attempt: number; schema_valid: boolean; per_field_confidence: Record<string, number> | null; prompt_version: string }>(
      `SELECT attempt, schema_valid, per_field_confidence, prompt_version FROM s1_extractions
        WHERE tenant_id = $1 AND request_id = $2 ORDER BY attempt`,
      [tenantId, req.id],
    ),
    deps.db.query<{ template_key: string; to_ref: string; status: string; sent_at: Date | null }>(
      `SELECT template_key, to_ref, status, sent_at FROM s1_notifications
        WHERE tenant_id = $1 AND request_id = $2 ORDER BY created_at`,
      [tenantId, req.id],
    ),
    deps.db.query<{ status: string; assignee_type: string | null; assignee_ref: string | null; completion_note: string | null }>(
      `SELECT status, assignee_type, assignee_ref, completion_note FROM s1_work_orders
        WHERE tenant_id = $1 AND request_id = $2`,
      [tenantId, req.id],
    ),
    deps.db.query<{ id: string; reason: string; summary: string; expires_at: Date; proposed: { duplicates?: { requestId: string; score: number }[] } | null }>(
      `SELECT h.id, h.reason, h.summary, h.expires_at, h.proposed FROM hitl_tasks h
         JOIN s1_run_requests rr ON rr.tenant_id = h.tenant_id AND rr.run_id = h.run_id
        WHERE h.tenant_id = $1 AND rr.request_id = $2 AND h.decision IS NULL AND h.decided_at IS NULL
        ORDER BY h.created_at`,
      [tenantId, req.id],
    ),
    deps.db.query<{ id: string; label: string; unit_reference: string | null }>(
      `SELECT id, label, unit_reference FROM s1_properties
        WHERE tenant_id = $1 AND is_active = true ORDER BY label, unit_reference`,
      [tenantId],
    ),
  ]);
  const task = tasks[0];
  const workOrder = workOrders[0];
  const latest = extractions[extractions.length - 1];
  const actable = canAct(auth);

  const decisionForm = task
    ? html`<section>
  <h2>Decision needed: ${task.reason}</h2>
  <p>${task.summary}</p>
  <p class="muted">Expires ${formatTime(task.expires_at)}. After that the request escalates instead of waiting.</p>
  ${actable
    ? html`<form method="post" action="/ui/hitl/${task.id}/decision">
    <div class="row">
      <div><label for="property_id">Property</label>
        <select id="property_id" name="property_id">
          <option value="">(keep as is)</option>
          ${properties.map((p) => html`<option value="${p.id}">${p.label}${p.unit_reference ? ` · ${p.unit_reference}` : ''}</option>`)}
        </select></div>
      <div><label for="unit_reference">Unit</label><input id="unit_reference" name="unit_reference" maxlength="100"></div>
      <div><label for="issue_category">Category</label><select id="issue_category" name="issue_category">${options(ISSUE_CATEGORIES, null, '(keep as is)')}</select></div>
      <div><label for="urgency">Urgency</label><select id="urgency" name="urgency">${options(URGENCIES, null, '(keep as is)')}</select></div>
      ${task.proposed?.duplicates?.length
        ? html`<div><label for="merge_into">Merge into</label><select id="merge_into" name="merge_into">
            <option value="">(do not merge)</option>
            ${task.proposed.duplicates.map((d) => html`<option value="${d.requestId}">${d.requestId} (score ${d.score})</option>`)}
          </select></div>`
        : ''}
    </div>
    <label for="note">Note (kept in the audit trail)</label>
    <input id="note" name="note" maxlength="500" size="80">
    <p>
      <button type="submit" name="decision" value="approve">Approve as proposed</button>
      <button type="submit" name="decision" value="edit">Apply my changes</button>
      <button type="submit" name="decision" value="reject">Reject</button>
    </p>
    <p class="muted">"Approve" ignores the fields above. "Apply my changes" uses only the fields you set.</p>
  </form>`
    : html`<p class="muted">Your role can view this request but not decide it.</p>`}
</section>`
    : '';

  const assignForm = actable && (req.status === 'triage_ready' || req.status === 'awaiting_assignment')
    ? html`<section><h2>Assign</h2>
  <form method="post" action="/ui/requests/${req.id}/assign" class="row">
    <div><label for="assigneeType">Assign to</label>
      <select id="assigneeType" name="assigneeType" required>${options(['vendor', 'technician', 'internal'], null, '(choose)')}</select></div>
    <div><label for="assigneeRef">Name or company</label><input id="assigneeRef" name="assigneeRef" maxlength="200" required></div>
    <div><label>&nbsp;</label><button type="submit">Assign</button></div>
  </form></section>`
    : '';

  const closeForm = actable && (req.status === 'assigned' || req.status === 'in_progress' || req.status === 'resolved')
    ? html`<section><h2>Close</h2>
  <form method="post" action="/ui/requests/${req.id}/close">
    <label for="completionNote">What was done (at least 5 characters)</label>
    <textarea id="completionNote" name="completionNote" rows="3" cols="80" minlength="5" maxlength="4000" required></textarea>
    <p><button type="submit">Close request</button></p>
  </form></section>`
    : '';

  const body = html`
<p><a href="/ui">← Queue</a></p>
<section>
  <table>
    <tr><th>Status</th><td>${req.status}</td><th>Urgency</th><td>${urgencyCell(req.urgency)} <span class="muted">(${req.urgency_source ?? '—'})</span></td></tr>
    <tr><th>Category</th><td>${req.issue_category ?? '—'}</td><th>Property</th><td>${req.label ?? '—'} ${req.unit_reference ? html`· unit ${req.unit_reference}` : ''}</td></tr>
    <tr><th>Reporter</th><td>${req.reporter_email ?? '—'}</td><th>Opened</th><td>${formatTime(req.opened_at)}</td></tr>
    <tr><th>First reply</th><td>${formatTime(req.first_response_at)}</td><th>Closed</th><td>${formatTime(req.closed_at)}</td></tr>
  </table>
  <h3>Message</h3>
  <pre>${req.description_raw}</pre>
</section>
${decisionForm}
${assignForm}
${closeForm}
${!actable && !task ? html`<p class="muted">Your role can view requests but not change them.</p>` : ''}
<section>
  <h2>What the model extracted</h2>
  ${latest
    ? html`<p>Prompt ${latest.prompt_version}, attempt ${latest.attempt}, ${latest.schema_valid ? 'valid' : html`<strong>invalid</strong>`}.</p>
      <table><tr><th>Field</th><th>Confidence</th></tr>
      ${Object.entries(latest.per_field_confidence ?? {}).map(([field, value]) => html`<tr><td>${field}</td><td>${value}</td></tr>`)}
      </table>`
    : html`<p class="muted">No extraction yet.</p>`}
</section>
<section>
  <h2>Work order</h2>
  ${workOrder
    ? html`<p>${workOrder.status}${workOrder.assignee_ref ? html` · ${workOrder.assignee_type}: ${workOrder.assignee_ref}` : ''}</p>
      ${workOrder.completion_note ? html`<pre>${workOrder.completion_note}</pre>` : ''}`
    : html`<p class="muted">No work order yet.</p>`}
</section>
<section>
  <h2>Timeline</h2>
  <table><tr><th>When</th><th>Event</th><th>By</th><th>Reason</th></tr>
  ${timeline.map((event) => html`<tr>
    <td>${formatTime(event.created_at)}</td><td>${event.event_type}</td>
    <td>${event.actor_type}${event.actor_id ? html` · ${event.actor_id}` : ''}</td><td>${event.reason ?? ''}</td>
  </tr>`)}
  </table>
</section>
<section>
  <h2>Messages sent</h2>
  ${notifications.length === 0
    ? html`<p class="muted">None.</p>`
    : html`<table><tr><th>Template</th><th>To</th><th>Status</th><th>Sent</th></tr>
      ${notifications.map((n) => html`<tr><td>${n.template_key}</td><td>${n.to_ref}</td><td>${n.status}</td><td>${formatTime(n.sent_at)}</td></tr>`)}
      </table>`}
</section>`;

  sendHtml(response, outcome.status, page({
    title: req.reference_code,
    body,
    operator: auth,
    notice: outcome.notice ?? null,
    error: outcome.error ?? null,
  }));
}

/** A form field: trimmed, and absent when empty, so "(keep as is)" sends nothing. */
function field(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function registerS1Ui(app: express.Express, deps: ServerDeps): void {
  const tenantId = deps.config.tenantId;

  app.get('/ui', (request, response) => renderQueue(deps, request, response));

  app.get('/ui/requests/:id', (request, response) => {
    const code = typeof request.query.notice === 'string' ? request.query.notice : '';
    return renderDetail(deps, response, request.params.id, { status: 200, notice: NOTICES[code] ?? null });
  });

  app.post('/ui/hitl/:id/decision', async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const owner = await deps.db.query<{ id: string }>(
      `SELECT rr.request_id AS id FROM hitl_tasks h
         JOIN s1_run_requests rr ON rr.tenant_id = h.tenant_id AND rr.run_id = h.run_id
        WHERE h.tenant_id = $1 AND h.id = $2`,
      [tenantId, request.params.id],
    );
    const requestId = owner[0]?.id;
    if (!requestId) {
      sendHtml(response, 404, page({ title: 'Not found', operator: authOf(response), error: 'This decision task does not exist.', body: html`<p><a href="/ui">Back to the queue</a></p>` }));
      return;
    }

    const decision = field(body, 'decision');
    const note = field(body, 'note');
    // Only "edit" carries changes: approving must never apply a field the
    // coordinator touched by accident before pressing the other button.
    const payload: Record<string, string> = {};
    if (note) payload.note = note;
    if (decision === 'edit') {
      for (const name of ['property_id', 'unit_reference', 'issue_category', 'urgency', 'merge_into']) {
        const value = field(body, name);
        if (value) payload[name] = value;
      }
    }

    const result = await decideHitl(deps, authOf(response), request.params.id, {
      decision,
      payload: Object.keys(payload).length > 0 ? payload : undefined,
    });
    if (!result.ok) {
      await renderDetail(deps, response, requestId, { status: result.status, error: result.message });
      return;
    }
    response.redirect(303, `/ui/requests/${encodeURIComponent(requestId)}?notice=decided`);
  });

  app.post('/ui/requests/:id/assign', async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const result = await assignRequest(deps, authOf(response), request.params.id, {
      assigneeType: field(body, 'assigneeType'),
      assigneeRef: field(body, 'assigneeRef'),
    });
    if (!result.ok) {
      await renderDetail(deps, response, request.params.id, { status: result.status, error: result.message });
      return;
    }
    response.redirect(303, `/ui/requests/${encodeURIComponent(request.params.id)}?notice=assigned`);
  });

  app.post('/ui/requests/:id/close', async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const result = await closeRequest(deps, authOf(response), request.params.id, {
      completionNote: field(body, 'completionNote'),
    });
    if (!result.ok) {
      await renderDetail(deps, response, request.params.id, { status: result.status, error: result.message });
      return;
    }
    response.redirect(303, `/ui/requests/${encodeURIComponent(request.params.id)}?notice=closed`);
  });
}

import type express from 'express';
import { authOf, fail, type ServerDeps } from '../../../platform/http/server.ts';
import { expireOverdue } from '../../../platform/hitl/service.ts';
import { kpi } from '../../../platform/observability/metrics.ts';
import { assignRequest, closeRequest, decideHitl } from './actions.ts';

/**
 * Coordinator JSON API. The same actions are available as pages in ui.ts
 * (ADR-0008); both call actions.ts, so the rules cannot drift apart.
 */
export function registerS1Routes(app: express.Express, deps: ServerDeps): void {
  const tenantId = deps.config.tenantId;

  app.get('/internal/requests', async (request, response) => {
    const status = typeof request.query.status === 'string' ? request.query.status : null;
    const limit = Math.min(Number(request.query.limit ?? 50) || 50, 200);
    const rows = await deps.db.query(
      `SELECT id, reference_code, status, urgency, issue_category, property_id, unit_reference,
              opened_at, first_response_at, duplicate_of
         FROM s1_requests
        WHERE tenant_id = $1 AND ($2::text IS NULL OR status = $2)
        ORDER BY opened_at DESC
        LIMIT $3`,
      [tenantId, status, limit],
    );
    response.json({ requests: rows });
  });

  app.get('/internal/requests/:id', async (request, response) => {
    const requestId = request.params.id;
    const rows = await deps.db.query<{ id: string }>(
      'SELECT id FROM s1_requests WHERE tenant_id = $1 AND id = $2',
      [tenantId, requestId],
    );
    if (!rows[0]) {
      fail(response, 404, 'not_found', 'request not found');
      return;
    }
    const requestRows = await deps.db.query(
      'SELECT * FROM s1_requests WHERE tenant_id = $1 AND id = $2',
      [tenantId, requestId],
    );
    const timeline = await deps.db.query(
      `SELECT event_type, actor_type, actor_id, reason, payload, created_at
         FROM s1_request_events WHERE tenant_id = $1 AND request_id = $2 ORDER BY created_at`,
      [tenantId, requestId],
    );
    const extractions = await deps.db.query(
      `SELECT attempt, schema_valid, per_field_confidence, prompt_version, created_at
         FROM s1_extractions WHERE tenant_id = $1 AND request_id = $2 ORDER BY attempt`,
      [tenantId, requestId],
    );
    const notifications = await deps.db.query(
      `SELECT template_key, to_ref, status, sent_at FROM s1_notifications
        WHERE tenant_id = $1 AND request_id = $2 ORDER BY created_at`,
      [tenantId, requestId],
    );
    const workOrder = await deps.db.query(
      `SELECT id, status, assignee_type, assignee_ref, completion_note
         FROM s1_work_orders WHERE tenant_id = $1 AND request_id = $2`,
      [tenantId, requestId],
    );
    response.json({
      request: requestRows[0],
      timeline,
      extractions,
      notifications,
      work_order: workOrder[0] ?? null,
    });
  });

  app.post('/internal/requests/:id/assign', async (request, response) => {
    const result = await assignRequest(deps, authOf(response), request.params.id, request.body);
    if (!result.ok) return fail(response, result.status, result.code, result.message);
    response.json({ ok: true, status: result.status });
  });

  app.post('/internal/requests/:id/close', async (request, response) => {
    const result = await closeRequest(deps, authOf(response), request.params.id, request.body);
    if (!result.ok) return fail(response, result.status, result.code, result.message);
    response.json({ ok: true, status: result.status });
  });

  app.get('/internal/hitl', async (_request, response) => {
    await expireOverdue(deps.db);
    const rows = await deps.db.query(
      `SELECT h.id, h.run_id, h.reason, h.summary, h.proposed, h.expires_at, h.created_at,
              r.reference_code, r.status AS request_status
         FROM hitl_tasks h
         -- Only S1's tasks: other systems share hitl_tasks (ADR-0011).
         JOIN workflow_runs wr ON wr.id = h.run_id AND wr.system_key = 's1-maintenance'
         LEFT JOIN s1_run_requests rr ON rr.tenant_id = h.tenant_id AND rr.run_id = h.run_id
         LEFT JOIN s1_requests r ON r.tenant_id = h.tenant_id AND r.id = rr.request_id
        WHERE h.tenant_id = $1 AND h.decision IS NULL AND h.decided_at IS NULL
        ORDER BY h.created_at`,
      [tenantId],
    );
    response.json({ tasks: rows });
  });

  app.post('/internal/hitl/:id/decision', async (request, response) => {
    const result = await decideHitl(deps, authOf(response), request.params.id, request.body);
    if (!result.ok) return fail(response, result.status, result.code, result.message);
    response.json({ ok: true, resumed: result.resumed });
  });

  app.get('/internal/kpi', async (request, response) => {
    const from =
      typeof request.query.from === 'string'
        ? new Date(request.query.from)
        : new Date(Date.now() - 30 * 86400_000);
    const to = typeof request.query.to === 'string' ? new Date(request.query.to) : new Date();
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      fail(response, 400, 'invalid_range', 'from/to must be ISO dates');
      return;
    }
    response.json(await kpi(deps.db, { tenantId, from, to }));
  });
}

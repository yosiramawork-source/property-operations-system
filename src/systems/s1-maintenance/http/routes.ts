import type express from 'express';
import { z } from 'zod';
import { authOf, fail, type ServerDeps } from '../../../platform/http/server.ts';
import { decideTask, expireOverdue } from '../../../platform/hitl/service.ts';
import { kpi } from '../../../platform/observability/metrics.ts';
import { DecisionPayloadSchema, type DecisionPayload } from '../domain/hitl-decision.ts';
import { changeRequestStatus, type RequestStatus } from '../domain/status.ts';
import { newId } from '../../../shared/ids.ts';

const assignSchema = z.object({
  assigneeType: z.enum(['vendor', 'technician', 'internal']),
  assigneeRef: z.string().min(1).max(200),
});

const closeSchema = z.object({
  completionNote: z.string().min(5).max(4000),
});

const decisionSchema = z.object({
  decision: z.enum(['approve', 'edit', 'reject']),
  payload: DecisionPayloadSchema.optional(),
});

/**
 * Checks the parts of a decision that only the database can answer. Returns a
 * message for the coordinator, or null when the payload can be applied.
 */
async function decisionProblem(
  deps: ServerDeps,
  tenantId: string,
  taskId: string,
  payload: DecisionPayload | undefined,
): Promise<string | null> {
  if (!payload) return null;

  if (payload.property_id) {
    const property = await deps.db.query<{ id: string }>(
      'SELECT id FROM s1_properties WHERE tenant_id = $1 AND id = $2',
      [tenantId, payload.property_id],
    );
    if (!property[0]) return `property_id ${payload.property_id} does not exist`;
  }

  if (payload.merge_into) {
    const task = await deps.db.query<{ proposed: { duplicates?: { requestId?: string }[] } | null }>(
      'SELECT proposed FROM hitl_tasks WHERE tenant_id = $1 AND id = $2',
      [tenantId, taskId],
    );
    // An unknown task is reported as 404 by decideTask; nothing to check here.
    if (task[0]) {
      const candidates = (task[0].proposed?.duplicates ?? []).map((candidate) => candidate.requestId);
      if (!candidates.includes(payload.merge_into)) {
        return 'merge_into must be one of the duplicate candidates proposed for this task';
      }
    }
  }

  return null;
}

/** Phase 1a coordinator surface: JSON + curl, no UI (ADR-0005). */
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
    const parsed = assignSchema.safeParse(request.body);
    if (!parsed.success) {
      fail(response, 400, 'invalid_body', parsed.error.issues.map((issue) => issue.message).join('; '));
      return;
    }
    const row = await deps.db.query<{ id: string; status: RequestStatus }>(
      'SELECT id, status FROM s1_requests WHERE tenant_id = $1 AND id = $2',
      [tenantId, request.params.id],
    );
    const current = row[0];
    if (!current) {
      fail(response, 404, 'not_found', 'request not found');
      return;
    }
    const operator = authOf(response).actorId;
    if (authOf(response).role === 'property_manager') {
      fail(response, 403, 'forbidden', 'property_manager cannot assign work');
      return;
    }

    if (current.status === 'triage_ready') {
      await changeRequestStatus(deps.db, {
        tenantId,
        requestId: current.id,
        from: 'triage_ready',
        to: 'awaiting_assignment',
        actorType: 'human',
        actorId: operator,
        reason: 'assign:started',
      });
      await changeRequestStatus(deps.db, {
        tenantId,
        requestId: current.id,
        from: 'awaiting_assignment',
        to: 'assigned',
        actorType: 'human',
        actorId: operator,
        reason: 'assign',
      });
    } else if (current.status === 'awaiting_assignment') {
      await changeRequestStatus(deps.db, {
        tenantId,
        requestId: current.id,
        from: 'awaiting_assignment',
        to: 'assigned',
        actorType: 'human',
        actorId: operator,
        reason: 'assign',
      });
    } else {
      fail(response, 409, 'invalid_state', `cannot assign from status ${current.status}`);
      return;
    }

    await deps.db.query(
      `UPDATE s1_work_orders
          SET assignee_type = $3, assignee_ref = $4, status = 'assigned', updated_at = now()
        WHERE tenant_id = $1 AND request_id = $2`,
      [tenantId, current.id, parsed.data.assigneeType, parsed.data.assigneeRef],
    );
    await deps.db.query(
      `INSERT INTO s1_request_events (id, tenant_id, request_id, event_type, actor_type, actor_id, reason, payload)
       VALUES ($1,$2,$3,'assigned','human',$4,'assign',$5)`,
      [newId('s1evt'), tenantId, current.id, operator, JSON.stringify(parsed.data)],
    );

    response.json({ ok: true, status: 'assigned' });
  });

  app.post('/internal/requests/:id/close', async (request, response) => {
    const parsed = closeSchema.safeParse(request.body);
    if (!parsed.success) {
      fail(response, 400, 'invalid_body', 'completionNote is required (min 5 characters)');
      return;
    }
    const row = await deps.db.query<{ id: string; status: RequestStatus }>(
      'SELECT id, status FROM s1_requests WHERE tenant_id = $1 AND id = $2',
      [tenantId, request.params.id],
    );
    const current = row[0];
    if (!current) {
      fail(response, 404, 'not_found', 'request not found');
      return;
    }
    if (current.status !== 'resolved' && current.status !== 'in_progress' && current.status !== 'assigned') {
      fail(response, 409, 'invalid_state', `cannot close from status ${current.status}`);
      return;
    }
    const operator = authOf(response).actorId;
    if (authOf(response).role === 'property_manager') {
      fail(response, 403, 'forbidden', 'property_manager cannot close work');
      return;
    }
    // Phase 1a has no endpoint for `in_progress`; the coordinator closes an
    // assigned request directly, and the timeline still shows `resolved` first.
    if (current.status === 'in_progress' || current.status === 'assigned') {
      await changeRequestStatus(deps.db, {
        tenantId,
        requestId: current.id,
        from: current.status,
        to: 'resolved',
        actorType: 'human',
        actorId: operator,
        reason: 'close:resolved',
      });
    }
    await changeRequestStatus(deps.db, {
      tenantId,
      requestId: current.id,
      from: 'resolved',
      to: 'closed',
      actorType: 'human',
      actorId: operator,
      reason: 'close',
    });
    await deps.db.query(
      `UPDATE s1_work_orders
          SET status = 'completed', completed_at = now(), completion_note = $3, updated_at = now()
        WHERE tenant_id = $1 AND request_id = $2`,
      [tenantId, current.id, parsed.data.completionNote],
    );
    await deps.db.query(
      `INSERT INTO s1_request_events (id, tenant_id, request_id, event_type, actor_type, actor_id, reason, payload)
       VALUES ($1,$2,$3,'closed','human',$4,'close',$5)`,
      [newId('s1evt'), tenantId, current.id, operator, JSON.stringify({ completion_note: parsed.data.completionNote })],
    );

    response.json({ ok: true, status: 'closed' });
  });

  app.get('/internal/hitl', async (_request, response) => {
    await expireOverdue(deps.db);
    const rows = await deps.db.query(
      `SELECT h.id, h.run_id, h.reason, h.summary, h.proposed, h.expires_at, h.created_at,
              r.reference_code, r.status AS request_status
         FROM hitl_tasks h
         LEFT JOIN s1_requests r ON r.run_id = h.run_id
        WHERE h.tenant_id = $1 AND h.decision IS NULL AND h.decided_at IS NULL
        ORDER BY h.created_at`,
      [tenantId],
    );
    response.json({ tasks: rows });
  });

  app.post('/internal/hitl/:id/decision', async (request, response) => {
    const parsed = decisionSchema.safeParse(request.body);
    if (!parsed.success) {
      fail(
        response,
        400,
        'invalid_body',
        parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; '),
      );
      return;
    }
    try {
      if (authOf(response).role === 'property_manager') {
        fail(response, 403, 'forbidden', 'property_manager cannot decide exceptions');
        return;
      }
      const problem = await decisionProblem(deps, tenantId, request.params.id, parsed.data.payload);
      if (problem) {
        fail(response, 400, 'invalid_body', problem);
        return;
      }
      const result = await decideTask(deps.db, {
        tenantId,
        taskId: request.params.id,
        decision: parsed.data.decision,
        payload: parsed.data.payload,
        decidedBy: authOf(response).actorId,
      });
      response.json({ ok: true, resumed: result.resumed });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not found/.test(message)) fail(response, 404, 'not_found', message);
      else if (/expired/.test(message)) fail(response, 409, 'expired', message);
      else if (/already decided/.test(message)) fail(response, 409, 'already_decided', message);
      else fail(response, 500, 'internal_error', message);
    }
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

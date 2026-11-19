import { z } from 'zod';
import type { AuthContext } from '../../../platform/http/auth.ts';
import type { ServerDeps } from '../../../platform/http/server.ts';
import { decideTask } from '../../../platform/hitl/service.ts';
import { newId } from '../../../shared/ids.ts';
import { DecisionPayloadSchema, type DecisionPayload } from '../domain/hitl-decision.ts';
import { changeRequestStatus, type RequestStatus } from '../domain/status.ts';

/**
 * Coordinator actions, shared by the JSON API (routes.ts) and the operator
 * pages (ui.ts) so both enforce exactly the same rules. Each returns either
 * success or the HTTP status, code and message the caller should report.
 */
export type ActionResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; status: number; code: string; message: string };

function refuse<T extends object>(status: number, code: string, message: string): ActionResult<T> {
  return { ok: false, status, code, message };
}

export const assignSchema = z.object({
  assigneeType: z.enum(['vendor', 'technician', 'internal']),
  assigneeRef: z.string().min(1).max(200),
});

export const closeSchema = z.object({
  completionNote: z.string().min(5).max(4000),
});

export const decisionSchema = z.object({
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

/**
 * A decision that lets the request go on must leave it with a property: the
 * next step is a work order, and a work order without a location sends a
 * technician nowhere. Found in the first real-mailbox test (15 November 2026),
 * where "Apply my changes" without a property created exactly that.
 * Rejecting needs no property, and merging into a duplicate creates no work
 * order of its own.
 */
async function missingPropertyProblem(
  deps: ServerDeps,
  tenantId: string,
  taskId: string,
  decision: 'approve' | 'edit' | 'reject',
  payload: DecisionPayload | undefined,
): Promise<string | null> {
  if (decision === 'reject' || payload?.merge_into) return null;
  if (decision === 'edit' && payload?.property_id) return null;
  const rows = await deps.db.query<{ property_id: string | null }>(
    `SELECT r.property_id FROM hitl_tasks h
       JOIN s1_run_requests rr ON rr.tenant_id = h.tenant_id AND rr.run_id = h.run_id
       JOIN s1_requests r ON r.tenant_id = h.tenant_id AND r.id = rr.request_id
      WHERE h.tenant_id = $1 AND h.id = $2`,
    [tenantId, taskId],
  );
  // An unknown task is reported as 404 by decideTask.
  if (!rows[0] || rows[0].property_id) return null;
  return 'choose a property first: the next step is a work order, and it needs a location (or reject the request)';
}

export async function assignRequest(
  deps: ServerDeps,
  auth: AuthContext,
  requestId: string,
  input: unknown,
): Promise<ActionResult<{ status: 'assigned' }>> {
  const tenantId = deps.config.tenantId;
  const parsed = assignSchema.safeParse(input);
  if (!parsed.success) {
    return refuse(400, 'invalid_body', parsed.error.issues.map((issue) => issue.message).join('; '));
  }
  const row = await deps.db.query<{ id: string; status: RequestStatus }>(
    'SELECT id, status FROM s1_requests WHERE tenant_id = $1 AND id = $2',
    [tenantId, requestId],
  );
  const current = row[0];
  if (!current) return refuse(404, 'not_found', 'request not found');
  const operator = auth.actorId;
  if (auth.role === 'property_manager') {
    return refuse(403, 'forbidden', 'property_manager cannot assign work');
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
    return refuse(409, 'invalid_state', `cannot assign from status ${current.status}`);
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

  return { ok: true, status: 'assigned' };
}

export async function closeRequest(
  deps: ServerDeps,
  auth: AuthContext,
  requestId: string,
  input: unknown,
): Promise<ActionResult<{ status: 'closed' }>> {
  const tenantId = deps.config.tenantId;
  const parsed = closeSchema.safeParse(input);
  if (!parsed.success) {
    return refuse(400, 'invalid_body', 'completionNote is required (min 5 characters)');
  }
  const row = await deps.db.query<{ id: string; status: RequestStatus }>(
    'SELECT id, status FROM s1_requests WHERE tenant_id = $1 AND id = $2',
    [tenantId, requestId],
  );
  const current = row[0];
  if (!current) return refuse(404, 'not_found', 'request not found');
  if (current.status !== 'resolved' && current.status !== 'in_progress' && current.status !== 'assigned') {
    return refuse(409, 'invalid_state', `cannot close from status ${current.status}`);
  }
  const operator = auth.actorId;
  if (auth.role === 'property_manager') {
    return refuse(403, 'forbidden', 'property_manager cannot close work');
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

  return { ok: true, status: 'closed' };
}

export async function decideHitl(
  deps: ServerDeps,
  auth: AuthContext,
  taskId: string,
  input: unknown,
): Promise<ActionResult<{ resumed: boolean }>> {
  const tenantId = deps.config.tenantId;
  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) {
    return refuse(
      400,
      'invalid_body',
      parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; '),
    );
  }
  try {
    if (auth.role === 'property_manager') {
      return refuse(403, 'forbidden', 'property_manager cannot decide exceptions');
    }
    // hitl_tasks is shared by every system (ADR-0011): S1 only answers its own.
    const own = await deps.db.query<{ system_key: string }>(
      `SELECT wr.system_key FROM hitl_tasks h JOIN workflow_runs wr ON wr.id = h.run_id
        WHERE h.tenant_id = $1 AND h.id = $2`,
      [tenantId, taskId],
    );
    if (own[0] && own[0].system_key !== 's1-maintenance') {
      return refuse(404, 'not_found', 'hitl task not found');
    }
    const problem = await decisionProblem(deps, tenantId, taskId, parsed.data.payload);
    if (problem) return refuse(400, 'invalid_body', problem);
    const noProperty = await missingPropertyProblem(deps, tenantId, taskId, parsed.data.decision, parsed.data.payload);
    if (noProperty) return refuse(400, 'property_required', noProperty);
    const result = await decideTask(deps.db, {
      tenantId,
      taskId,
      decision: parsed.data.decision,
      payload: parsed.data.payload,
      decidedBy: auth.actorId,
    });
    return { ok: true, resumed: result.resumed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not found/.test(message)) return refuse(404, 'not_found', message);
    if (/expired/.test(message)) return refuse(409, 'expired', message);
    if (/already decided/.test(message)) return refuse(409, 'already_decided', message);
    return refuse(500, 'internal_error', message);
  }
}

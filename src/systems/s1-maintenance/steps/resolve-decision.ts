import type { Step, StepContext } from '../../../platform/orchestration/types.ts';
import { findTaskForRun } from '../../../platform/hitl/service.ts';
import { BusinessRuleError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import { DecisionPayloadSchema, describeIssues } from '../domain/hitl-decision.ts';
import { addTimelineEvent, changeRequestStatus, type RequestStatus } from '../domain/status.ts';
import { loadS1Config } from '../domain/system-config.ts';
import { loadEventPayload, loadRequest, type RequestRow } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';
import type { GateOutput } from './gate.ts';
import { buildTemplateData, sendTemplate } from './notify.ts';

/**
 * An emergency that has to wait for a person still gets its acknowledgement
 * now. The coordinator and the property manager were already alerted by
 * `alert_emergency`, but the reporter heard nothing until someone decided. The
 * chaos tests of 18 November 2026 caught this as `emergency_unanswered`: a
 * flood flagged as a possible duplicate of an earlier one waited in the queue
 * with no reply to the tenant. The later `notify` send of the same template is
 * idempotent per (request, template, recipient), so the reporter gets it once.
 */
async function acknowledgeEmergencyBeforeWaiting(ctx: StepContext, request: RequestRow): Promise<void> {
  if (request.urgency !== 'emergency') return;
  const payload = await loadEventPayload(ctx.db, ctx.eventId);
  const config = await loadS1Config(ctx.db, ctx.tenant.tenantId);
  const data = await buildTemplateData(ctx, request, config);
  await sendTemplate(ctx, request, payload, data, 'request_ack', payload.from.address);
}

async function advanceTo(
  ctx: Parameters<Step['run']>[0],
  requestId: string,
  to: RequestStatus,
  reason: string,
): Promise<void> {
  const request = await loadRequest(ctx.db, ctx.tenant.tenantId, requestId);
  if (request.status === to) return;
  if (request.status !== 'new' && request.status !== 'needs_info') return;
  await changeRequestStatus(ctx.db, {
    tenantId: ctx.tenant.tenantId,
    requestId,
    from: request.status,
    to,
    actorType: 'system',
    reason,
  });
}

/**
 * Applies the gate decision. When the decision is HITL and no decision exists
 * yet, this step waits; on resume the same step reads the human's answer and
 * proceeds. That is why it is never memoized while awaiting.
 */
export const resolveDecisionStep: Step = {
  name: 'resolve_decision',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput;
    const gate = ctx.outputs.gate as GateOutput;
    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);
    const decision = gate.decision;

    if (decision.kind === 'auto') {
      await advanceTo(ctx, request.id, 'triage_ready', 'gate:auto');
      return { kind: 'continue', output: { final: 'auto' } };
    }

    if (decision.kind === 'needs_info') {
      await advanceTo(ctx, request.id, 'needs_info', 'gate:needs_info');
      return {
        kind: 'continue',
        output: { final: 'needs_info', missing: decision.missing, questions: gate.questions },
      };
    }

    const task = await findTaskForRun(ctx.db, ctx.tenant.tenantId, ctx.runId, ctx.stepName);
    if (!task) {
      await acknowledgeEmergencyBeforeWaiting(ctx, request);
      return {
        kind: 'wait_human',
        reason: decision.reason,
        summary: summarize(request.reference_code, decision.reason, gate),
        proposed: { decision, match: gate.match, duplicates: gate.duplicate_candidates },
        output: { decision },
      };
    }

    if (task.decision === null) {
      if (task.decided_at !== null) {
        return { kind: 'reject', reason: 'hitl_task_expired', output: { final: 'expired' } };
      }
      return {
        kind: 'wait_human',
        reason: decision.reason,
        summary: task.summary,
        proposed: task.proposed,
        output: { decision },
      };
    }

    if (task.decision === 'reject') {
      if (request.status === 'new' || request.status === 'needs_info' || request.status === 'triage_ready') {
        await changeRequestStatus(ctx.db, {
          tenantId: ctx.tenant.tenantId,
          requestId: request.id,
          from: request.status,
          to: 'rejected',
          actorType: 'human',
          actorId: task.decided_by,
          reason: 'hitl:reject',
        });
      }
      return { kind: 'reject', reason: 'hitl_rejected', output: { final: 'rejected' } };
    }

    // A payload that cannot be applied goes back to a human as a new task; it
    // must never reach the database as a constraint violation and a dead run.
    const parsedPayload = DecisionPayloadSchema.safeParse(task.decision_payload ?? {});
    if (!parsedPayload.success) {
      throw new BusinessRuleError(`decision payload is not valid: ${describeIssues(parsedPayload.error)}`);
    }
    const payload = parsedPayload.data;

    // Only a request the system itself proposed can be the merge target: the
    // candidates are same-tenant, same-property by construction. Checked before
    // anything is written, so a bad target changes nothing.
    const mergeTarget = decision.reason === 'possible_duplicate' ? (payload.merge_into ?? null) : null;
    if (mergeTarget && !gate.duplicate_candidates.some((candidate) => candidate.requestId === mergeTarget)) {
      throw new BusinessRuleError(`merge target ${mergeTarget} is not one of the proposed duplicate candidates`);
    }

    if (task.decision === 'edit') {
      if (payload.property_id) {
        const property = await ctx.db.query<{ id: string }>(
          'SELECT id FROM s1_properties WHERE tenant_id = $1 AND id = $2',
          [ctx.tenant.tenantId, payload.property_id],
        );
        if (!property[0]) {
          throw new BusinessRuleError(`edited property ${payload.property_id} does not exist for this tenant`);
        }
      }

      await ctx.db.query(
        `UPDATE s1_requests
            SET property_id = COALESCE($3, property_id),
                unit_reference = COALESCE($4, unit_reference),
                issue_category = COALESCE($5, issue_category),
                urgency = COALESCE($6, urgency),
                urgency_source = 'human',
                updated_at = now()
          WHERE tenant_id = $1 AND id = $2`,
        [
          ctx.tenant.tenantId,
          request.id,
          payload.property_id ?? null,
          payload.unit_reference ?? null,
          payload.issue_category ?? null,
          payload.urgency ?? null,
        ],
      );

      await addTimelineEvent(ctx.db, {
        tenantId: ctx.tenant.tenantId,
        requestId: request.id,
        eventType: 'note_added',
        actorType: 'human',
        actorId: task.decided_by,
        reason: 'hitl:edit',
        payload,
      });
    }

    if (decision.reason === 'possible_duplicate' && gate.duplicate_candidates.length > 0) {
      for (const candidate of gate.duplicate_candidates) {
        await ctx.db.query(
          `INSERT INTO s1_duplicate_links (id, tenant_id, request_id, candidate_id, score, decision, decided_by, decided_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,now())
           ON CONFLICT (request_id, candidate_id) DO NOTHING`,
          [
            newId('s1dup'),
            ctx.tenant.tenantId,
            request.id,
            candidate.requestId,
            candidate.score.toFixed(3),
            mergeTarget === candidate.requestId ? 'merged' : 'separate',
            task.decided_by ?? 'unknown',
          ],
        );
      }
      if (mergeTarget) {
        await ctx.db.query(
          `UPDATE s1_requests SET duplicate_of = $3, status = 'duplicate', updated_at = now()
            WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenant.tenantId, request.id, mergeTarget],
        );
        await addTimelineEvent(ctx.db, {
          tenantId: ctx.tenant.tenantId,
          requestId: request.id,
          eventType: 'status_changed',
          actorType: 'human',
          actorId: task.decided_by,
          reason: 'hitl:merge',
          payload: { from: request.status, to: 'duplicate', merged_into: mergeTarget },
        });
        return { kind: 'reject', reason: 'merged_duplicate', output: { final: 'duplicate' } };
      }
    }

    // Second line of defence behind actions.ts: whatever path the decision came
    // through, a request without a property must not become a work order. The
    // business-rule error sends the run back to a person with a new task.
    const decided = await loadRequest(ctx.db, ctx.tenant.tenantId, request.id);
    if (!decided.property_id) {
      throw new BusinessRuleError(
        'the decision left the request without a property; choose the property (a work order needs a location) or reject it',
      );
    }

    await advanceTo(ctx, request.id, 'triage_ready', `hitl:${task.decision}`);
    return {
      kind: 'continue',
      output: { final: 'triage_ready', decision: task.decision, decided_by: task.decided_by },
    };
  },
};

function summarize(referenceCode: string, reason: string, gate: GateOutput): string {
  const match = gate.match;
  const duplicateHint =
    gate.duplicate_candidates.length > 0
      ? ` Possible duplicate of ${gate.duplicate_candidates.map((c) => c.requestId).join(', ')}.`
      : '';
  // The coordinator must see every location, or the second one is lost here
  // instead of in the pipeline.
  const locationHint = match.locations?.multiple
    ? ` Message names more than one location (buildings: ${match.locations.buildings.join(', ') || 'none named'}; ` +
      `units: ${match.locations.units.join(', ') || 'none named'}). Handle each location as its own request.`
    : '';
  return `${referenceCode}: ${reason}. Category ${gate.extraction.issue_category}, urgency ${gate.extraction.urgency}. ` +
    `Property match score ${match.score} (${match.method ?? 'none'}).${duplicateHint}${locationHint}`;
}

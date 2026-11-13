import type { Step } from '../../../platform/orchestration/types.ts';
import { findTaskForRun } from '../../../platform/hitl/service.ts';
import { BusinessRuleError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import { addTimelineEvent, changeRequestStatus, type RequestStatus } from '../domain/status.ts';
import { loadRequest } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';
import type { GateOutput } from './gate.ts';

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

    if (task.decision === 'edit') {
      const payload = (task.decision_payload ?? {}) as {
        property_id?: string | null;
        unit_reference?: string | null;
        issue_category?: string;
        urgency?: string;
      };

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
      const mergeTarget = (task.decision_payload as { merge_into?: string } | null)?.merge_into ?? null;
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
  return `${referenceCode}: ${reason}. Category ${gate.extraction.issue_category}, urgency ${gate.extraction.urgency}. ` +
    `Property match score ${match.score} (${match.method ?? 'none'}).${duplicateHint}`;
}

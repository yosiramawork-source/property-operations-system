import type { Step } from '../../../platform/orchestration/types.ts';
import { addTimelineEvent } from '../domain/status.ts';
import { decideUrgency } from '../domain/urgency.ts';
import { loadS1Config } from '../domain/system-config.ts';
import { loadEventPayload, loadRequest, loadSourceText } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';
import { requireExtraction } from './extract.ts';

/**
 * The model proposes; the rules decide. Rules only raise urgency, so a model
 * that says "routine" about a flood cannot lower it (AC-3).
 */
export const applyUrgencyStep: Step = {
  name: 'apply_urgency',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput;
    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);
    const extraction = requireExtraction(ctx.outputs);
    const config = await loadS1Config(ctx.db, ctx.tenant.tenantId);

    // Keyword rules read the subject as well as the body: "Gas smell" in a
    // subject line is an emergency even when the body only says "please come".
    const payload = await loadEventPayload(ctx.db, ctx.eventId);
    const decision = decideUrgency({
      text: await loadSourceText(ctx.db, request, payload),
      modelUrgency: extraction.urgency,
      category: extraction.issue_category,
      rules: config.urgencyRules,
    });

    await ctx.db.query(
      `UPDATE s1_requests SET urgency = $3, urgency_source = $4, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [ctx.tenant.tenantId, request.id, decision.urgency, decision.source],
    );

    if (decision.raisedBy.length > 0) {
      await addTimelineEvent(ctx.db, {
        tenantId: ctx.tenant.tenantId,
        requestId: request.id,
        eventType: 'urgency_raised',
        actorType: 'system',
        reason: decision.raisedBy[0],
        payload: {
          from: extraction.urgency,
          to: decision.urgency,
          reasons: decision.raisedBy,
        },
      });
    }

    return { kind: 'continue', output: { urgency: decision } };
  },
};

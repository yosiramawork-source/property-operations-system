import type { Step } from '../../../platform/orchestration/types.ts';
import { addTimelineEvent } from '../domain/status.ts';
import { loadEventPayload, loadRequest } from '../state/requests.ts';

const MAX_DESCRIPTION = 20_000;

/**
 * A reply on an existing thread adds evidence to the same request. It never
 * creates a second request and never re-sends an acknowledgement
 * (Review Focus #2).
 */
export const mergeFollowupStep: Step = {
  // Named `prepare` on purpose: downstream steps read the request id from
  // `outputs.prepare` regardless of which pipeline started the run.
  name: 'prepare',
  async run(ctx) {
    const payload = await loadEventPayload(ctx.db, ctx.eventId);
    if (!payload.request_id) throw new Error('follow-up pipeline ran without a request id');

    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, payload.request_id);
    // Automation owns a request only until triage_ready (design §1.1). After
    // that a human may have corrected the property, category or urgency, so a
    // reply is recorded as evidence but never re-analysed over their decision.
    const reanalyse = request.status === 'new' || request.status === 'needs_info';
    const addition = (payload.text ?? '').trim();
    const combined = addition.length === 0 ? request.description_raw : `${request.description_raw}\n\n${addition}`;

    await ctx.db.query(
      `UPDATE s1_requests SET description_raw = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [ctx.tenant.tenantId, request.id, combined.slice(0, MAX_DESCRIPTION)],
    );

    await addTimelineEvent(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      requestId: request.id,
      eventType: 'note_added',
      actorType: 'system',
      reason: 'email_followup',
      payload: {
        message_id: payload.message_id,
        from: payload.from.address,
        characters_added: addition.length,
        reanalysed: reanalyse,
        status_at_receipt: request.status,
      },
    });

    if (!reanalyse) {
      return {
        kind: 'done',
        output: { requestId: request.id, isFollowup: true, reanalysed: false, reason: `status:${request.status}` },
      };
    }

    return { kind: 'continue', output: { requestId: request.id, isFollowup: true, reanalysed: true } };
  },
};

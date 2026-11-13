import type { Step } from '../../../platform/orchestration/types.ts';
import { addTimelineEvent } from '../domain/status.ts';
import { loadEventPayload, loadRequest, recordAttachments } from '../state/requests.ts';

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

    // The timeline note is the marker that this message was merged. If the step
    // runs again (worker died after the commit), the text is not appended twice.
    const merged = await ctx.db.query(
      `SELECT 1 FROM s1_request_events
        WHERE tenant_id = $1 AND request_id = $2
          AND event_type = 'note_added' AND reason = 'email_followup'
          AND payload->>'message_id' = $3`,
      [ctx.tenant.tenantId, request.id, payload.message_id],
    );

    if (merged.length === 0) {
      await ctx.db.tx(async (tx) => {
        await tx.query(
          `UPDATE s1_requests SET description_raw = $3, updated_at = now()
            WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenant.tenantId, request.id, combined.slice(0, MAX_DESCRIPTION)],
        );

        // Photos sent in a reply belong to the request too; without a row here
        // the files would sit on disk where retention can never find them.
        await recordAttachments(tx, ctx.tenant.tenantId, request.id, payload.attachments);

        await addTimelineEvent(tx, {
          tenantId: ctx.tenant.tenantId,
          requestId: request.id,
          eventType: 'note_added',
          actorType: 'system',
          reason: 'email_followup',
          payload: {
            message_id: payload.message_id,
            from: payload.from.address,
            characters_added: addition.length,
            attachments: payload.attachments.length,
            reanalysed: reanalyse,
            status_at_receipt: request.status,
          },
        });
      });
    }

    if (!reanalyse) {
      return {
        kind: 'done',
        output: { requestId: request.id, isFollowup: true, reanalysed: false, reason: `status:${request.status}` },
      };
    }

    return { kind: 'continue', output: { requestId: request.id, isFollowup: true, reanalysed: true } };
  },
};

import { newId } from '../../../shared/ids.ts';
import type { Step } from '../../../platform/orchestration/types.ts';
import type { EmailEventPayload } from './ingest-email.ts';
import { loadEventPayload, recordAttachments } from '../state/requests.ts';
import { nextReferenceCode } from '../domain/status.ts';
import { addTimelineEvent } from '../domain/status.ts';

/**
 * Creates the domain row as *baseline* data only: reference code, raw text and
 * attachments. Category, urgency and property are decided by later steps, so
 * the audit trail can show exactly when each value was learned.
 */
export const prepareStep: Step = {
  name: 'prepare',
  async run(ctx) {
    const payload = await loadEventPayload(ctx.db, ctx.eventId);

    if (payload.request_id) {
      return { kind: 'continue', output: { requestId: payload.request_id, isFollowup: true } };
    }

    // The request is written in one transaction below. If the worker died after
    // that commit but before this step was recorded as done, the step runs
    // again: reuse the row instead of failing on the one-request-per-run rule.
    const existing = await ctx.db.query<{ id: string; reference_code: string }>(
      'SELECT id, reference_code FROM s1_requests WHERE tenant_id = $1 AND run_id = $2',
      [ctx.tenant.tenantId, ctx.runId],
    );
    if (existing[0]) {
      return {
        kind: 'continue',
        output: { requestId: existing[0].id, referenceCode: existing[0].reference_code },
      };
    }

    const descriptionRaw = (payload.text ?? payload.subject ?? '').trim();
    if (descriptionRaw.length === 0) {
      throw new Error('inbound email has no usable text');
    }

    const requestId = newId('s1req');
    const referenceCode = await ctx.db.tx(async (tx) => {
      const code = await nextReferenceCode(tx, ctx.tenant.tenantId);

      await tx.query(
        `INSERT INTO s1_requests (id, tenant_id, run_id, event_id, channel, source_external_id,
                                  reference_code, issue_category, urgency, urgency_source,
                                  description_raw, status)
         VALUES ($1,$2,$3,$4,'email',$5,$6,'other','routine','none',$7,'new')`,
        [
          requestId,
          ctx.tenant.tenantId,
          ctx.runId,
          ctx.eventId,
          payload.message_id,
          code,
          descriptionRaw.slice(0, 20_000),
        ],
      );

      await recordAttachments(tx, ctx.tenant.tenantId, requestId, payload.attachments);

      await addTimelineEvent(tx, {
        tenantId: ctx.tenant.tenantId,
        requestId,
        eventType: 'received',
        actorType: 'system',
        reason: 'email',
        payload: {
          message_id: payload.message_id,
          from: payload.from.address,
          subject: payload.subject,
          attachments: payload.attachments.length,
        },
      });

      return code;
    });

    return { kind: 'continue', output: { requestId, referenceCode } };
  },
};

export type PrepareOutput = { requestId: string; referenceCode: string; isFollowup?: boolean };
export type { EmailEventPayload };

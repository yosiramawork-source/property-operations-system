import { newId } from '../../../shared/ids.ts';
import type { Step } from '../../../platform/orchestration/types.ts';
import type { EmailEventPayload } from './ingest-email.ts';
import { loadEventPayload, recordAttachments } from '../state/requests.ts';
import { nextReferenceCode } from '../domain/status.ts';
import { addTimelineEvent } from '../domain/status.ts';

/**
 * The text a request starts from. An email can carry only a photo, or nothing
 * usable at all: chaos test C11 (18 November 2026) sent a photo with no text
 * and no subject, and the run failed for good. A tenant who sent something is
 * still owed an answer, so the request is opened with a description that says
 * what arrived; the extraction then has nothing to go on and the tenant is
 * asked for the details.
 */
export function describeEmail(payload: Pick<EmailEventPayload, 'text' | 'subject' | 'attachments' | 'attachments_not_stored'>): string {
  const text = payload.text?.trim() || payload.subject?.trim() || '';
  if (text) return text;
  const names = [
    ...payload.attachments.map((attachment) => attachment.filename ?? 'unnamed'),
    ...(payload.attachments_not_stored ?? []).map((attachment) => attachment.filename ?? 'unnamed'),
  ];
  return names.length > 0
    ? `(No text in the email. Attachments: ${names.join(', ')}.)`
    : '(Empty email: no subject and no text.)';
}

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

    const descriptionRaw = describeEmail(payload);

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
          ...(payload.attachments_not_stored?.length
            ? { attachments_not_stored: payload.attachments_not_stored.map((a) => `${a.filename ?? 'unnamed'} (${Math.round(a.bytes / 1024 / 1024)} MB)`) }
            : {}),
        },
      });

      return code;
    });

    return { kind: 'continue', output: { requestId, referenceCode } };
  },
};

export type PrepareOutput = { requestId: string; referenceCode: string; isFollowup?: boolean };
export type { EmailEventPayload };

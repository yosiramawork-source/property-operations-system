import { newId } from '../../../shared/ids.ts';
import type { Step } from '../../../platform/orchestration/types.ts';
import type { EmailEventPayload } from './ingest-email.ts';
import { loadEventPayload } from '../state/requests.ts';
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

    const requestId = newId('s1req');
    const referenceCode = await nextReferenceCode(ctx.db, ctx.tenant.tenantId);
    const descriptionRaw = (payload.text ?? payload.subject ?? '').trim();
    if (descriptionRaw.length === 0) {
      throw new Error('inbound email has no usable text');
    }

    await ctx.db.query(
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
        referenceCode,
        descriptionRaw.slice(0, 20_000),
      ],
    );

    for (const attachment of payload.attachments) {
      await ctx.db.query(
        `INSERT INTO s1_attachments (id, tenant_id, request_id, kind, storage_ref, mime_type, bytes, checksum_sha256)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (tenant_id, checksum_sha256) DO NOTHING`,
        [
          newId('s1att'),
          ctx.tenant.tenantId,
          requestId,
          attachment.kind,
          attachment.storageRef,
          attachment.mimeType,
          attachment.bytes,
          attachment.checksum,
        ],
      );
    }

    await addTimelineEvent(ctx.db, {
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

    return { kind: 'continue', output: { requestId, referenceCode } };
  },
};

export type PrepareOutput = { requestId: string; referenceCode: string; isFollowup?: boolean };
export type { EmailEventPayload };

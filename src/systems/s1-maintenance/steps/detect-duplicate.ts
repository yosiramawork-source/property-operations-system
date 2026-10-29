import type { Step } from '../../../platform/orchestration/types.ts';
import { findDuplicateCandidates } from '../domain/duplicate.ts';
import { addTimelineEvent } from '../domain/status.ts';
import { loadS1Config } from '../domain/system-config.ts';
import { loadRequest } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';
import { requireExtraction } from './extract.ts';

export const detectDuplicateStep: Step = {
  name: 'detect_duplicate',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput;
    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);
    const extraction = requireExtraction(ctx.outputs);
    const config = await loadS1Config(ctx.db, ctx.tenant.tenantId);

    const candidates = await findDuplicateCandidates(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      propertyId: request.property_id,
      category: request.issue_category,
      description: request.description_normalized ?? request.description_raw,
      excludeRequestId: request.id,
      windowHours: config.duplicateWindowHours,
      threshold: config.thresholds.duplicate,
    });

    if (candidates.length > 0) {
      await addTimelineEvent(ctx.db, {
        tenantId: ctx.tenant.tenantId,
        requestId: request.id,
        eventType: 'duplicate_flagged',
        actorType: 'system',
        reason: 'possible_duplicate',
        payload: {
          candidates,
          category: extraction.issue_category,
          window_hours: config.duplicateWindowHours,
        },
      });
    }

    return { kind: 'continue', output: { candidates } };
  },
};

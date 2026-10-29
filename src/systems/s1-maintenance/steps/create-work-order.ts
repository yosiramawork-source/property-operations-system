import type { Step } from '../../../platform/orchestration/types.ts';
import { newId } from '../../../shared/ids.ts';
import { loadRequest } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';

/**
 * Phase 1a: the local work order is the source of truth. There is no PMS write,
 * so nothing can partially succeed there (systems/s1-maintenance/context/rules.md §4).
 */
export const createWorkOrderStep: Step = {
  name: 'create_work_order',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput;
    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);

    if (request.status !== 'triage_ready') {
      return { kind: 'continue', output: { created: false, reason: `status:${request.status}` } };
    }

    const inserted = await ctx.db.query<{ id: string }>(
      `INSERT INTO s1_work_orders (id, tenant_id, request_id, status)
       VALUES ($1,$2,$3,'created')
       ON CONFLICT (request_id) DO NOTHING
       RETURNING id`,
      [newId('s1wo'), ctx.tenant.tenantId, request.id],
    );

    return {
      kind: 'continue',
      output: { created: inserted.length > 0, workOrderId: inserted[0]?.id ?? null },
    };
  },
};

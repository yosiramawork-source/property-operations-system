import type { Step } from '../../../platform/orchestration/types.ts';
import { loadS1Config } from '../domain/system-config.ts';
import { sendNotification } from '../services/notification-service.ts';
import { loadEventPayload, loadRequest } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';
import type { GateOutput } from './gate.ts';

/**
 * Templates only, never model text. Every send is idempotent per
 * (request, template, recipient), which is what AC-7 measures.
 */
export const notifyStep: Step = {
  name: 'notify',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput;
    const gate = ctx.outputs.gate as GateOutput;
    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);
    const payload = await loadEventPayload(ctx.db, ctx.eventId);
    const config = await loadS1Config(ctx.db, ctx.tenant.tenantId);

    const reporter = payload.from.address;
    const coordinators =
      config.coordinatorEmails.length > 0 ? config.coordinatorEmails : ctx.config.mail.coordinatorEmails;
    const summary = (request.description_normalized ?? request.description_raw).slice(0, 300);
    const reasons = gate.decision.kind === 'hitl' ? [gate.decision.reason] : [];

    const data = {
      referenceCode: request.reference_code,
      category: request.issue_category,
      urgency: request.urgency,
      summary,
      propertyLabel: null as string | null,
      unitReference: request.unit_reference,
      questions: gate.questions,
      reasons,
      queueUrl: config.queueUrl,
      receivedAt: request.opened_at,
    };

    if (request.property_id) {
      const property = await ctx.db.query<{ label: string }>(
        'SELECT label FROM s1_properties WHERE tenant_id = $1 AND id = $2',
        [ctx.tenant.tenantId, request.property_id],
      );
      data.propertyLabel = property[0]?.label ?? null;
    }

    const results: { template: string; to: string; status: string }[] = [];

    const send = async (templateKey: Parameters<typeof sendNotification>[1]['templateKey'], to: string) => {
      const result = await sendNotification(
        { db: ctx.db, config: ctx.config, tenant: ctx.tenant, mail: ctx.mail },
        {
          requestId: request.id,
          referenceCode: request.reference_code,
          templateKey,
          toRef: to,
          data,
          inReplyTo: payload.message_id,
          references: payload.references,
        },
      );
      results.push({ template: templateKey, to, status: result.status });
    };

    if (request.status === 'needs_info') {
      await send('needs_info', reporter);
    } else if (request.status === 'triage_ready') {
      await send('request_ack', reporter);
      for (const coordinator of coordinators) await send('coordinator_alert', coordinator);
      if (request.urgency === 'emergency') {
        for (const coordinator of coordinators) await send('emergency_alert', coordinator);
      }
    }

    return { kind: 'done', output: { notifications: results, final: request.status } };
  },
};

import type { Step, StepContext } from '../../../platform/orchestration/types.ts';
import type { TemplateData, TemplateKey } from '../domain/notifications.ts';
import { loadS1Config, type S1Config } from '../domain/system-config.ts';
import { sendNotification } from '../services/notification-service.ts';
import { loadEventPayload, loadRequest, type RequestRow } from '../state/requests.ts';
import type { EmailEventPayload } from './ingest-email.ts';
import type { PrepareOutput } from './prepare.ts';
import type { GateOutput } from './gate.ts';

export type SentNotification = { template: string; to: string; status: string };

export function coordinatorRecipients(config: S1Config, ctx: StepContext): string[] {
  return config.coordinatorEmails.length > 0 ? config.coordinatorEmails : ctx.config.mail.coordinatorEmails;
}

/** Coordinators and property managers, each address once (rules §1.3). */
export function emergencyRecipients(config: S1Config, ctx: StepContext): string[] {
  const all = [...coordinatorRecipients(config, ctx), ...config.propertyManagerEmails];
  return [...new Set(all.map((address) => address.trim().toLowerCase()).filter((address) => address.length > 0))];
}

export async function buildTemplateData(
  ctx: StepContext,
  request: RequestRow,
  config: S1Config,
  extras: { questions?: string[]; reasons?: string[] } = {},
): Promise<TemplateData> {
  let propertyLabel: string | null = null;
  if (request.property_id) {
    const property = await ctx.db.query<{ label: string }>(
      'SELECT label FROM s1_properties WHERE tenant_id = $1 AND id = $2',
      [ctx.tenant.tenantId, request.property_id],
    );
    propertyLabel = property[0]?.label ?? null;
  }
  return {
    referenceCode: request.reference_code,
    category: request.issue_category,
    urgency: request.urgency,
    summary: (request.description_normalized ?? request.description_raw).slice(0, 300),
    propertyLabel,
    unitReference: request.unit_reference,
    questions: extras.questions ?? [],
    reasons: extras.reasons ?? [],
    queueUrl: config.queueUrl,
    receivedAt: request.opened_at,
  };
}

/** One templated send for this request; idempotent per (request, template, recipient). */
export async function sendTemplate(
  ctx: StepContext,
  request: RequestRow,
  payload: EmailEventPayload,
  data: TemplateData,
  templateKey: TemplateKey,
  to: string,
): Promise<SentNotification> {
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
  return { template: templateKey, to, status: result.status };
}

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
    const data = await buildTemplateData(ctx, request, config, {
      questions: gate.questions,
      reasons: gate.decision.kind === 'hitl' ? [gate.decision.reason] : [],
    });

    const results: SentNotification[] = [];
    const send = async (templateKey: TemplateKey, to: string): Promise<void> => {
      results.push(await sendTemplate(ctx, request, payload, data, templateKey, to));
    };

    if (request.status === 'needs_info') {
      await send('needs_info', reporter);
    } else if (request.status === 'triage_ready') {
      await send('request_ack', reporter);
      for (const coordinator of coordinatorRecipients(config, ctx)) await send('coordinator_alert', coordinator);
      // Normally already sent by `alert_emergency`; this covers a request that a
      // human raised to emergency during review. The send is idempotent.
      if (request.urgency === 'emergency') {
        for (const recipient of emergencyRecipients(config, ctx)) await send('emergency_alert', recipient);
      }
    }

    return { kind: 'done', output: { notifications: results, final: request.status } };
  },
};

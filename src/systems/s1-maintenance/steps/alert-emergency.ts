import type { Step } from '../../../platform/orchestration/types.ts';
import { loadS1Config } from '../domain/system-config.ts';
import { loadEventPayload, loadRequest } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';
import { buildTemplateData, emergencyRecipients, sendTemplate, type SentNotification } from './notify.ts';

/**
 * Tells people about an emergency the moment urgency is known, before the
 * duplicate check, the gate and any human decision. Waiting for triage is
 * exactly what systems/s1-maintenance/context/rules.md §1.4 forbids: a flood
 * reported without a unit number used to notify nobody but the reporter.
 *
 * It is its own step so that a mail failure retries only the send.
 */
export const alertEmergencyStep: Step = {
  name: 'alert_emergency',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput;
    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);
    if (request.urgency !== 'emergency') {
      return { kind: 'continue', output: { emergency: false, notifications: [] } };
    }

    const payload = await loadEventPayload(ctx.db, ctx.eventId);
    const config = await loadS1Config(ctx.db, ctx.tenant.tenantId);
    const data = await buildTemplateData(ctx, request, config);

    const notifications: SentNotification[] = [];
    for (const recipient of emergencyRecipients(config, ctx)) {
      notifications.push(await sendTemplate(ctx, request, payload, data, 'emergency_alert', recipient));
    }

    return { kind: 'continue', output: { emergency: true, notifications } };
  },
};

import type { Config } from '../../../platform/config.ts';
import type { MailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { defineNotificationTable, sendOnce, type NotificationStatus } from '../../../platform/notifications/send-once.ts';
import type { BounceHook } from '../../../platform/notifications/bounces.ts';
import type { Db } from '../../../platform/state/db.ts';
import type { TenantContext } from '../../../platform/tenancy/tenant-context.ts';
import { newId } from '../../../shared/ids.ts';
import { renderTemplate, type TemplateData, type TemplateKey } from '../domain/notifications.ts';

export type { NotificationStatus };

/** S1's notification table, declared to the platform's send-once (ADR-0014 item 1). */
export const S1_NOTIFICATIONS = defineNotificationTable({
  table: 's1_notifications',
  ownerColumn: 'request_id',
  idPrefix: 's1ntf',
});

/**
 * One template per request per recipient, enforced by a unique constraint.
 * Retries reuse the reserved row, so a transport failure does not consume the
 * single allowed send (AC-7). The send itself is the platform's; what follows a
 * send (first response time, timeline) is S1's own.
 */
export async function sendNotification(
  deps: { db: Db; config: Config; tenant: TenantContext; mail: MailSender },
  input: {
    requestId: string;
    referenceCode: string;
    templateKey: TemplateKey;
    toRef: string;
    data: TemplateData;
    inReplyTo?: string | null;
    references?: string[];
    actorId?: string;
  },
): Promise<{ notificationId: string; status: NotificationStatus; messageId: string | null }> {
  const to = input.toRef.trim().toLowerCase();
  const rendered = renderTemplate(input.templateKey, input.data, deps.tenant.locale);
  const result = await sendOnce(deps, S1_NOTIFICATIONS, {
    tenantId: deps.tenant.tenantId,
    ownerId: input.requestId,
    templateKey: input.templateKey,
    to,
    content: {
      subject: rendered.subject,
      text: rendered.text,
      inReplyTo: input.inReplyTo ?? null,
      references: input.references ?? [],
    },
  });
  if (result.status !== 'sent') return result;

  if (input.templateKey === 'request_ack' || input.templateKey === 'needs_info') {
    await deps.db.query(
      `UPDATE s1_requests SET first_response_at = COALESCE(first_response_at, now())
        WHERE tenant_id = $1 AND id = $2`,
      [deps.tenant.tenantId, input.requestId],
    );
  }

  await deps.db.query(
    `INSERT INTO s1_request_events (id, tenant_id, request_id, event_type, actor_type, actor_id, reason, payload)
     VALUES ($1,$2,$3,'notified','system',$4,$5,$6)`,
    [
      newId('s1evt'),
      deps.tenant.tenantId,
      input.requestId,
      input.actorId ?? 'notifier',
      input.templateKey,
      JSON.stringify({ to, notification_id: result.notificationId }),
    ],
  );

  return result;
}

/**
 * One of S1's emails bounced (ADR-0019): the timeline says so. The request
 * itself does not change: `first_response_at` stays, because it measures when
 * we answered, and the alert `s1_reporter_unreachable` asks a person to act.
 */
export const recordS1Bounce: BounceHook = async (tx, bounced) => {
  await tx.query(
    `INSERT INTO s1_request_events (id, tenant_id, request_id, event_type, actor_type, actor_id, reason, payload)
     VALUES ($1,$2,$3,'note_added','system','notifier','email_bounced',$4)`,
    [newId('s1evt'), bounced.tenantId, bounced.ownerId, JSON.stringify({ notification_id: bounced.id, template: bounced.templateKey, status: bounced.status })],
  );
};

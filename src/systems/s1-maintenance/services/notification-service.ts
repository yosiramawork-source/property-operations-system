import type { Config } from '../../../platform/config.ts';
import type { MailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import type { Db } from '../../../platform/state/db.ts';
import type { TenantContext } from '../../../platform/tenancy/tenant-context.ts';
import { PermanentError, errorMessage } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import { renderTemplate, type TemplateData, type TemplateKey } from '../domain/notifications.ts';

export type NotificationStatus = 'sent' | 'skipped_duplicate' | 'undeliverable';

type NotificationRow = { id: string; status: string; provider_message_id: string | null };

function senderDomain(from: string | null | undefined): string {
  if (!from) return 'operator.local';
  const at = from.lastIndexOf('@');
  return at === -1 ? 'operator.local' : from.slice(at + 1).replace(/[^a-z0-9.-]/gi, '') || 'operator.local';
}

/**
 * One template per request per recipient, enforced by a unique constraint.
 * Retries reuse the reserved row, so a transport failure does not consume the
 * single allowed send (AC-7).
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
  if (deps.config.mail.selfAddresses.includes(to)) {
    throw new Error(`refusing to send ${input.templateKey} to our own address ${to}`);
  }

  const existing = await deps.db.query<NotificationRow>(
    `SELECT id, status, provider_message_id FROM s1_notifications
      WHERE tenant_id = $1 AND request_id = $2 AND template_key = $3 AND to_ref = $4`,
    [deps.tenant.tenantId, input.requestId, input.templateKey, to],
  );

  let row = existing[0];
  if (row && (row.status === 'sent' || row.status === 'delivered')) {
    return { notificationId: row.id, status: 'skipped_duplicate', messageId: row.provider_message_id };
  }

  if (!row) {
    const id = newId('s1ntf');
    const inserted = await deps.db.query<NotificationRow>(
      `INSERT INTO s1_notifications (id, tenant_id, request_id, template_key, channel, to_ref, status)
       VALUES ($1,$2,$3,$4,'email',$5,'queued')
       ON CONFLICT (tenant_id, request_id, template_key, to_ref) DO NOTHING
       RETURNING id, status, provider_message_id`,
      [id, deps.tenant.tenantId, input.requestId, input.templateKey, to],
    );
    row = inserted[0];
    if (!row) {
      const again = await deps.db.query<NotificationRow>(
        `SELECT id, status, provider_message_id FROM s1_notifications
          WHERE tenant_id = $1 AND request_id = $2 AND template_key = $3 AND to_ref = $4`,
        [deps.tenant.tenantId, input.requestId, input.templateKey, to],
      );
      row = again[0]!;
      if (row.status === 'sent' || row.status === 'delivered') {
        return { notificationId: row.id, status: 'skipped_duplicate', messageId: row.provider_message_id };
      }
    }
  }

  const notificationId = row.id;
  const domain = senderDomain(deps.config.mail.smtp?.from ?? deps.config.mail.selfAddresses[0]);
  // Stored without angle brackets and lowercased: Message-IDs are compared
  // case-sensitively by the database, and the ULID part is uppercase. One
  // canonical form on both sides keeps thread lookups exact.
  const messageId = `${notificationId}@${domain}`.toLowerCase();
  const rendered = renderTemplate(input.templateKey, input.data, deps.tenant.locale);

  try {
    await deps.mail.send({
      to,
      subject: rendered.subject,
      text: rendered.text,
      messageId: `<${messageId}>`,
      inReplyTo: input.inReplyTo ?? undefined,
      references: input.references ?? [],
    });
  } catch (error) {
    const undeliverable = error instanceof PermanentError;
    await deps.db.query(
      `UPDATE s1_notifications SET status = $2, error = $3 WHERE id = $1`,
      [notificationId, undeliverable ? 'undeliverable' : 'failed', errorMessage(error).slice(0, 500)],
    );
    if (undeliverable) {
      return { notificationId, status: 'undeliverable', messageId: null };
    }
    throw error;
  }

  await deps.db.query(
    `UPDATE s1_notifications
        SET status = 'sent', provider_message_id = $2, sent_at = now(), error = NULL
      WHERE id = $1`,
    [notificationId, messageId],
  );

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
      JSON.stringify({ to, notification_id: notificationId }),
    ],
  );

  return { notificationId, status: 'sent', messageId };
}

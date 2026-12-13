/**
 * Acknowledger and Redirect Sender (design §9.2, AC-2). Every email goes
 * through the platform's send-once with S3's notification table: one row per
 * (inquiry, template, recipient), and a retry reuses that row.
 *
 * The 24-hour windows cannot be a unique index, so each is held by a lock in
 * the same transaction that reserves the row:
 *   - lead reply: the lead row (SELECT ... FOR UPDATE);
 *   - maintenance redirect: an advisory lock on (tenant, address), because the
 *     sender has no row of its own.
 * A reservation by another email that has not been sent yet still counts: its
 * own retry will send it, so this one must not.
 */
import type { MailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import type { Config } from '../../../platform/config.ts';
import { deliverNotification, reserveNotification } from '../../../platform/notifications/send-once.ts';
import type { Db } from '../../../platform/state/db.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { isOwnAddress } from '../../../platform/adapters/email/addresses.ts';
import { renderTemplate, type TemplateData, type TemplateKey } from '../domain/templates.ts';
import { S3_NOTIFICATIONS } from './notifications-table.ts';

const COUNTING = ['queued', 'sent', 'delivered', 'failed'];

export type ReplyOutcome =
  | { status: 'sent' | 'undeliverable' | 'already_sent'; notificationId: string; messageId: string | null }
  | { status: 'skipped_interval'; blockingNotificationId: string };

type Deps = { db: Db; config: Config; mail: MailSender };

async function deliver(
  deps: Deps,
  input: { notificationId: string; to: string; data: TemplateData; locale: string; inReplyTo: string | null; replyTo: string },
): Promise<{ status: 'sent' | 'undeliverable'; messageId: string | null }> {
  const rendered = renderTemplate(input.data, input.locale);
  const thread = input.inReplyTo ? `<${input.inReplyTo}>` : null;
  return deliverNotification(deps, S3_NOTIFICATIONS, {
    notificationId: input.notificationId,
    to: input.to,
    content: { subject: rendered.subject, text: rendered.text, inReplyTo: thread, references: thread ? [thread] : [], replyTo: input.replyTo },
  });
}

function refuseOwn(to: string, own: readonly string[]): void {
  // Second line behind the reply rule (design §3.2): never mail ourselves.
  if (isOwnAddress(to, own)) throw new PermanentError(`refusing to send to our own address ${to}`);
}

/** At most one lead reply per lead per window, and one per (inquiry, template, recipient). */
export async function sendLeadReply(
  deps: Deps,
  input: {
    tenantId: string;
    inquiryId: string;
    leadId: string;
    to: string;
    template: Extract<TemplateKey, `lead_ack_${string}`>;
    data: TemplateData;
    locale: string;
    inReplyTo: string | null;
    replyTo: string;
    windowHours: number;
    ownAddresses: readonly string[];
  },
): Promise<ReplyOutcome> {
  refuseOwn(input.to, input.ownAddresses);
  const reserved = await deps.db.tx(async (tx) => {
    await tx.query('SELECT id FROM s3_leads WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [input.tenantId, input.leadId]);
    const blocking = await tx.query<{ id: string }>(
      `SELECT id FROM s3_notifications
        WHERE tenant_id = $1 AND lead_id = $2 AND inquiry_id <> $3 AND template_key LIKE 'lead_ack_%'
          AND status = ANY($4::text[]) AND created_at > now() - make_interval(hours => $5)
        ORDER BY created_at LIMIT 1`,
      [input.tenantId, input.leadId, input.inquiryId, COUNTING, input.windowHours],
    );
    if (blocking[0]) return { kind: 'blocked' as const, id: blocking[0].id };
    return reserveNotification(tx, S3_NOTIFICATIONS, {
      tenantId: input.tenantId,
      ownerId: input.inquiryId,
      templateKey: input.template,
      to: input.to,
      extra: { lead_id: input.leadId },
    });
  });
  if (reserved.kind === 'blocked') return { status: 'skipped_interval', blockingNotificationId: reserved.id };
  if (reserved.kind === 'already_sent') return { status: 'already_sent', notificationId: reserved.notificationId, messageId: reserved.messageId };
  const sent = await deliver(deps, { notificationId: reserved.notificationId, to: input.to, data: input.data, locale: input.locale, inReplyTo: input.inReplyTo, replyTo: input.replyTo });
  return { ...sent, notificationId: reserved.notificationId };
}

/** At most one maintenance redirect per address per window (design §8 step 3). */
export async function sendRedirect(
  deps: Deps,
  input: {
    tenantId: string;
    inquiryId: string;
    to: string;
    data: Extract<TemplateData, { key: 'maintenance_redirect' }>;
    locale: string;
    inReplyTo: string | null;
    replyTo: string;
    windowHours: number;
    ownAddresses: readonly string[];
  },
): Promise<ReplyOutcome> {
  refuseOwn(input.to, input.ownAddresses);
  const to = input.to.trim().toLowerCase();
  const reserved = await deps.db.tx(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`s3redirect:${input.tenantId}:${to}`]);
    const blocking = await tx.query<{ id: string }>(
      `SELECT id FROM s3_notifications
        WHERE tenant_id = $1 AND to_ref = $2 AND template_key = 'maintenance_redirect' AND inquiry_id <> $3
          AND status = ANY($4::text[]) AND created_at > now() - make_interval(hours => $5)
        ORDER BY created_at LIMIT 1`,
      [input.tenantId, to, input.inquiryId, COUNTING, input.windowHours],
    );
    if (blocking[0]) return { kind: 'blocked' as const, id: blocking[0].id };
    return reserveNotification(tx, S3_NOTIFICATIONS, { tenantId: input.tenantId, ownerId: input.inquiryId, templateKey: 'maintenance_redirect', to });
  });
  if (reserved.kind === 'blocked') return { status: 'skipped_interval', blockingNotificationId: reserved.id };
  if (reserved.kind === 'already_sent') return { status: 'already_sent', notificationId: reserved.notificationId, messageId: reserved.messageId };
  const sent = await deliver(deps, { notificationId: reserved.notificationId, to, data: input.data, locale: input.locale, inReplyTo: input.inReplyTo, replyTo: input.replyTo });
  return { ...sent, notificationId: reserved.notificationId };
}

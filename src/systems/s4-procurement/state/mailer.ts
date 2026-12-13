/**
 * S4's emails, sent at most once (design §7, §8). One `s4_notifications` row
 * per (tenant, object, template, recipient): the object is the purchase order
 * for `po_issue` and `po_cancel`, the invitation for the other templates, so a
 * replacement PO for the same vendor is a new object and does reach them.
 *
 * Two things the platform's `sendOnce` does not do, and S4 needs:
 *   - a row that is `undeliverable` is final: it is never sent again
 *     (the platform would reserve it again, because it is not "done");
 *   - a row already `sent` when a run resumes still gets its bookkeeping:
 *     the invitation or PO is marked `sent` and the timeline written, once
 *     (S3 finding 2). Without it a PO that reached the vendor stays `approved`.
 */
import type { Config } from '../../../platform/config.ts';
import type { MailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { isOwnAddress } from '../../../platform/adapters/email/addresses.ts';
import { deliverNotification, normalizeRecipient, reserveNotification } from '../../../platform/notifications/send-once.ts';
import type { Db, Queryable } from '../../../platform/state/db.ts';
import { PermanentError } from '../../../shared/errors.ts';
import type { S4Config } from '../domain/config.ts';
import { renderTemplate, type TemplateData, type TemplateKey } from '../domain/templates.ts';
import { addS4Event, hasNotificationEvent } from './events.ts';
import { S4_NOTIFICATIONS } from './notifications-table.ts';

export type PlannedEmail = {
  rfqId: string;
  rfqVendorId: string;
  purchaseOrderId: string | null;
  templateKey: TemplateKey;
  to: string;
  /** Who pressed the button; null only for the automatic reminder (constraint s4_notifications_requested_by). */
  requestedBy: string | null;
  data: TemplateData;
  /** The invitation's Message-ID (canonical, without brackets) for every email after it: one thread per vendor. */
  thread: string | null;
};

export type SendOutcome = { status: 'sent' | 'already_sent' | 'undeliverable'; notificationId: string; messageId: string | null };

type Deps = { db: Db; config: Config; mail: MailSender };

/** The Message-ID of the invitation email, for In-Reply-To and References. */
export async function invitationThread(db: Queryable, tenantId: string, rfqVendorId: string): Promise<string | null> {
  const rows = await db.query<{ provider_message_id: string | null }>(
    `SELECT provider_message_id FROM s4_notifications
      WHERE tenant_id = $1 AND rfq_vendor_id = $2 AND template_key = 'rfq_invite' AND status IN ('sent','delivered')
      ORDER BY created_at LIMIT 1`,
    [tenantId, rfqVendorId],
  );
  return rows[0]?.provider_message_id ?? null;
}

/** The notification row of one planned email, if it exists yet. */
export async function notificationOf(db: Queryable, tenantId: string, email: Pick<PlannedEmail, 'rfqVendorId' | 'purchaseOrderId' | 'templateKey' | 'to'>): Promise<{ id: string; status: string; provider_message_id: string | null } | null> {
  const rows = await db.query<{ id: string; status: string; provider_message_id: string | null }>(
    `SELECT id, status, provider_message_id FROM s4_notifications WHERE tenant_id = $1 AND owner_id = $2 AND template_key = $3 AND to_ref = $4`,
    [tenantId, email.purchaseOrderId ?? email.rfqVendorId, email.templateKey, normalizeRecipient(email.to)],
  );
  return rows[0] ?? null;
}

/**
 * The domain side of a send: invitation or PO status and the timeline, once
 * per notification. Safe to call again for the same row.
 */
export async function recordSendOutcome(
  db: Db,
  input: { tenantId: string; email: PlannedEmail; notificationId: string; outcome: 'sent' | 'undeliverable'; messageId: string | null },
): Promise<void> {
  const { email } = input;
  await db.tx(async (tx) => {
    await tx.query('SELECT id FROM s4_rfq_vendors WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [input.tenantId, email.rfqVendorId]);
    if (email.templateKey === 'rfq_invite') {
      if (input.outcome === 'sent') {
        await tx.query(
          `UPDATE s4_rfq_vendors SET status = 'sent', sent_at = COALESCE(sent_at, now()), updated_at = now()
            WHERE tenant_id = $1 AND id = $2 AND status IN ('draft','undeliverable')`,
          [input.tenantId, email.rfqVendorId],
        );
      } else {
        await tx.query(`UPDATE s4_rfq_vendors SET status = 'undeliverable', updated_at = now() WHERE tenant_id = $1 AND id = $2 AND status = 'draft'`, [
          input.tenantId,
          email.rfqVendorId,
        ]);
      }
    }
    if (email.templateKey === 'po_issue' && input.outcome === 'sent' && email.purchaseOrderId) {
      await tx.query(
        `UPDATE s4_purchase_orders SET status = 'sent', sent_at = COALESCE(sent_at, now()), updated_at = now()
          WHERE tenant_id = $1 AND id = $2 AND status = 'approved'`,
        [input.tenantId, email.purchaseOrderId],
      );
    }
    const eventType = input.outcome === 'sent' ? 'email_sent' : 'email_undeliverable';
    if (!(await hasNotificationEvent(tx, input.tenantId, eventType, input.notificationId))) {
      await addS4Event(tx, {
        tenantId: input.tenantId,
        rfqId: email.rfqId,
        rfqVendorId: email.rfqVendorId,
        purchaseOrderId: email.purchaseOrderId,
        eventType,
        actorType: 'system',
        reason: input.outcome === 'undeliverable' ? 'recipient_rejected' : null,
        payload: { notification_id: input.notificationId, template: email.templateKey, to: normalizeRecipient(email.to), message_id: input.messageId, requested_by: email.requestedBy },
      });
    }
  });
}

/** Sends one planned email at most once, or completes the bookkeeping of an earlier send. */
export async function sendS4Email(deps: Deps, input: { tenantId: string; locale: string; s4: S4Config; email: PlannedEmail }): Promise<SendOutcome> {
  const { email } = input;
  const to = normalizeRecipient(email.to);
  if (deps.config.mail.selfAddresses.includes(to) || isOwnAddress(to, [...input.s4.inboundAddresses, ...deps.config.mail.selfAddresses])) {
    throw new PermanentError(`refusing to send ${email.templateKey} to our own address ${to}`);
  }
  const existing = await notificationOf(deps.db, input.tenantId, email);
  if (existing?.status === 'undeliverable') {
    await recordSendOutcome(deps.db, { tenantId: input.tenantId, email, notificationId: existing.id, outcome: 'undeliverable', messageId: null });
    return { status: 'undeliverable', notificationId: existing.id, messageId: null };
  }
  const reserved = await reserveNotification(deps.db, S4_NOTIFICATIONS, {
    tenantId: input.tenantId,
    ownerId: email.purchaseOrderId ?? email.rfqVendorId,
    templateKey: email.templateKey,
    to,
    extra: { rfq_vendor_id: email.rfqVendorId, purchase_order_id: email.purchaseOrderId, requested_by: email.requestedBy },
  });
  if (reserved.kind === 'already_sent') {
    await recordSendOutcome(deps.db, { tenantId: input.tenantId, email, notificationId: reserved.notificationId, outcome: 'sent', messageId: reserved.messageId });
    return { status: 'already_sent', notificationId: reserved.notificationId, messageId: reserved.messageId };
  }
  const rendered = renderTemplate(email.data, input.locale);
  const thread = email.thread ? `<${email.thread}>` : null;
  const result = await deliverNotification(deps, S4_NOTIFICATIONS, {
    notificationId: reserved.notificationId,
    to,
    content: {
      subject: rendered.subject,
      text: rendered.text,
      from: input.s4.fromAddress,
      replyTo: input.s4.inboundAddresses[0]!,
      inReplyTo: thread,
      references: thread ? [thread] : [],
    },
  });
  await recordSendOutcome(deps.db, { tenantId: input.tenantId, email, notificationId: reserved.notificationId, outcome: result.status, messageId: result.messageId });
  return { status: result.status, notificationId: reserved.notificationId, messageId: result.messageId };
}

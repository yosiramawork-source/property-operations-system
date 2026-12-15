import type { BounceHook } from '../../../platform/notifications/bounces.ts';
import { addS4Event, hasNotificationEvent } from './events.ts';

/**
 * One of S4's emails bounced (ADR-0019). The timeline gets the line it would
 * have had if the server had refused the address at once. An invitation that
 * was never answered becomes `undeliverable`, so nobody waits for that vendor;
 * a later answer still moves it to `quoted` or `declined`. A purchase order
 * keeps its status: whether to call the vendor, cancel, or choose another one
 * is for staff, and the alert `s4_vendor_unreachable` names it.
 */
export const recordS4Bounce: BounceHook = async (tx, bounced) => {
  const { tenantId, templateKey } = bounced;
  const rfqVendorId = bounced.extra.rfq_vendor_id ?? null;
  // Locked as a send (state/mailer.ts) and a recorded quote lock it, so they cannot interleave.
  const invitation = await tx.query<{ rfq_id: string }>('SELECT rfq_id FROM s4_rfq_vendors WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, rfqVendorId]);
  if (templateKey === 'rfq_invite' || templateKey === 'rfq_reminder') {
    await tx.query(`UPDATE s4_rfq_vendors SET status = 'undeliverable', updated_at = now() WHERE tenant_id = $1 AND id = $2 AND status = 'sent'`, [tenantId, rfqVendorId]);
  }
  if (await hasNotificationEvent(tx, tenantId, 'email_undeliverable', bounced.id)) return;
  await addS4Event(tx, {
    tenantId,
    rfqId: invitation[0]?.rfq_id ?? null,
    rfqVendorId,
    purchaseOrderId: bounced.extra.purchase_order_id ?? null,
    eventType: 'email_undeliverable',
    actorType: 'system',
    reason: 'bounced',
    payload: { notification_id: bounced.id, template: templateKey, status: bounced.status },
  });
};

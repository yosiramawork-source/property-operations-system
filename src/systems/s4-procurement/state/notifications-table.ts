import { defineNotificationTable } from '../../../platform/notifications/send-once.ts';

/**
 * S4's outgoing email (schema §10, design §8). The owner is the purchase order
 * for `po_issue` and `po_cancel`, and the invitation for every other template:
 * a replacement PO to the same vendor is a new owner, so it is really sent.
 */
export const S4_NOTIFICATIONS = defineNotificationTable({
  table: 's4_notifications',
  ownerColumn: 'owner_id',
  idPrefix: 's4ntf',
  extraColumns: ['rfq_vendor_id', 'purchase_order_id', 'requested_by'],
});

import { defineNotificationTable } from '../../../platform/notifications/send-once.ts';

/**
 * S3's notification table, declared to the platform's send-once (ADR-0014
 * item 1). One row per (tenant, inquiry, template, recipient); `lead_id` is
 * filled for lead replies and empty for the maintenance redirect.
 */
export const S3_NOTIFICATIONS = defineNotificationTable({
  table: 's3_notifications',
  ownerColumn: 'inquiry_id',
  idPrefix: 's3ntf',
  extraColumns: ['lead_id'],
});

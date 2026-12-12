/**
 * What S3 hands to the platform's processes (ADR-0011): its pipeline, its part
 * of email intake, its pages, its alerts, its weekly section and its
 * retention. Listed in src/systems/registry.ts.
 */
import type { SystemModule } from '../../platform/system-module.ts';
import { registerS3Http } from './http/ui.ts';
import { S3_NOTIFICATIONS } from './state/notifications-table.ts';
import { ingestS3Email } from './steps/ingest-email.ts';
import { PIPELINES } from './steps/pipeline.ts';
import { S3_SYSTEM_KEY } from './system-key.ts';

export const s3System: SystemModule = {
  key: S3_SYSTEM_KEY,
  pipelines: PIPELINES,
  emailHandler: ingestS3Email,
  notificationTables: [S3_NOTIFICATIONS],
  registerHttp: registerS3Http,
  uiNav: { href: '/ui/leads', label: 'Leasing' },
};

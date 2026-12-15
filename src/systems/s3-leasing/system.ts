/**
 * What S3 hands to the platform's processes (ADR-0011): its pipeline, its part
 * of email intake, its pages, its alerts, its weekly section and its
 * retention. Listed in src/systems/registry.ts.
 */
import type { SystemModule } from '../../platform/system-module.ts';
import { checkS3Alerts } from './alerts.ts';
import { registerS3Http } from './http/ui.ts';
import { applyS3Retention, renderS3Weekly, s3WeeklyNumbers } from './report.ts';
import { recordS3Bounce } from './state/bounces.ts';
import { S3_NOTIFICATIONS } from './state/notifications-table.ts';
import { ingestS3Email } from './steps/ingest-email.ts';
import { PIPELINES } from './steps/pipeline.ts';
import { S3_SYSTEM_KEY } from './system-key.ts';

export const s3System: SystemModule = {
  key: S3_SYSTEM_KEY,
  pipelines: PIPELINES,
  emailHandler: ingestS3Email,
  notificationTables: [S3_NOTIFICATIONS],
  onEmailBounced: recordS3Bounce,
  registerHttp: registerS3Http,
  uiNav: { href: '/ui/leads', label: 'Leasing' },
  checkAlerts: checkS3Alerts,
  weeklySection: async (db, input) => renderS3Weekly(await s3WeeklyNumbers(db, input)),
  applyRetention: async (db, input) => ({ ...(await applyS3Retention(db, { apply: input.apply, ...(input.now ? { now: input.now } : {}) })) }),
};

/**
 * What S4 hands to the platform's processes (ADR-0011): its pipelines, its
 * part of email intake, its pages, its alerts, its weekly section and its
 * retention. Listed in src/systems/registry.ts.
 */
import type { SystemModule } from '../../platform/system-module.ts';
import { checkS4Alerts } from './alerts.ts';
import { registerS4Http } from './http/ui.ts';
import { applyS4Retention, renderS4Weekly, s4WeeklyNumbers } from './report.ts';
import { recordS4Bounce } from './state/bounces.ts';
import { S4_NOTIFICATIONS } from './state/notifications-table.ts';
import { ingestS4Email } from './steps/ingest-email.ts';
import { PIPELINES } from './steps/pipeline.ts';
import { S4_SYSTEM_KEY } from './system-key.ts';

export const s4System: SystemModule = {
  key: S4_SYSTEM_KEY,
  pipelines: PIPELINES,
  emailHandler: ingestS4Email,
  registerHttp: registerS4Http,
  uiNav: { href: '/ui/procurement', label: 'Procurement' },
  notificationTables: [S4_NOTIFICATIONS],
  onEmailBounced: recordS4Bounce,
  checkAlerts: checkS4Alerts,
  weeklySection: async (db, input) => renderS4Weekly(await s4WeeklyNumbers(db, input)),
  applyRetention: async (db, input) => ({ ...(await applyS4Retention(db, input)) }),
};

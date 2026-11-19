/**
 * What S2 hands to the platform's processes (ADR-0011): its pipeline, its part
 * of email intake, its pages and its alerts. Listed in src/systems/registry.ts.
 */
import type { SystemModule } from '../../platform/system-module.ts';
import { checkS2Alerts } from './alerts.ts';
import { applyS2Retention, renderS2Weekly, s2WeeklyNumbers } from './report.ts';
import { registerS2Ui } from './http/ui.ts';
import { ingestS2Email } from './steps/ingest-email.ts';
import { PIPELINES } from './steps/pipeline.ts';
import { S2_SYSTEM_KEY } from './system-key.ts';

export const s2System: SystemModule = {
  key: S2_SYSTEM_KEY,
  pipelines: PIPELINES,
  emailHandler: ingestS2Email,
  registerHttp: registerS2Ui,
  uiNav: { href: '/ui/invoices', label: 'Invoices' },
  checkAlerts: checkS2Alerts,
  weeklySection: async (db, input) => renderS2Weekly(await s2WeeklyNumbers(db, input)),
  applyRetention: async (db, input) => ({ ...(await applyS2Retention(db, input)) }),
};

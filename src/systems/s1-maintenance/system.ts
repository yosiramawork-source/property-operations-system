/**
 * What S1 hands to the platform's processes (ADR-0011): its pipelines, its
 * part of email intake, its routes and pages, and its alert on emails that did
 * not arrive. Listed in src/systems/registry.ts.
 */
import type { SystemModule } from '../../platform/system-module.ts';
import { checkS1Alerts } from './alerts.ts';
import { registerS1Routes } from './http/routes.ts';
import { registerS1Ui } from './http/ui.ts';
import { S1_NOTIFICATIONS, recordS1Bounce } from './services/notification-service.ts';
import { ingestS1Email } from './steps/ingest-email.ts';
import { PIPELINES } from './steps/pipeline.ts';
import { S1_SYSTEM_KEY } from './system-key.ts';

export const s1System: SystemModule = {
  key: S1_SYSTEM_KEY,
  pipelines: PIPELINES,
  emailHandler: ingestS1Email,
  notificationTables: [S1_NOTIFICATIONS],
  onEmailBounced: recordS1Bounce,
  registerHttp: (app, deps) => {
    registerS1Routes(app, deps);
    registerS1Ui(app, deps);
  },
  uiNav: { href: '/ui', label: 'Maintenance' },
  checkAlerts: checkS1Alerts,
};

import { newId } from '../../../shared/ids.ts';
import type { Db } from '../../../platform/state/db.ts';
import { writeAudit } from '../../../platform/tenancy/tenant-context.ts';
import { DEFAULT_THRESHOLDS, loadS1Config } from '../domain/system-config.ts';

/**
 * Turns S1 on for a tenant with the reviewed default thresholds (design §6,
 * T-B3), the coordinators who receive alerts, and the page link sent in them.
 * Existing settings are left alone; a change after go-live is deliberate.
 */
export async function enableS1(
  db: Db,
  input: {
    tenantId: string;
    queueUrl: string;
    coordinatorEmails: string[];
    propertyManagerEmails: string[];
    actor: string;
  },
): Promise<'created' | 'exists'> {
  if (input.coordinatorEmails.length === 0) {
    throw new Error('at least one coordinator email is required (COORDINATOR_EMAILS): HITL alerts must reach a person');
  }
  const config = {
    thresholds: DEFAULT_THRESHOLDS,
    queue_url: input.queueUrl,
    coordinator_emails: input.coordinatorEmails,
    property_manager_emails: input.propertyManagerEmails,
  };

  const rows = await db.query(
    `INSERT INTO tenant_systems (id, tenant_id, system_key, config)
     VALUES ($1, $2, 's1-maintenance', $3)
     ON CONFLICT (tenant_id, system_key) DO NOTHING
     RETURNING id`,
    [newId('tns'), input.tenantId, JSON.stringify(config)],
  );
  // Read back through the same parser the pipeline uses, so a bad value fails
  // here and not on the first email.
  await loadS1Config(db, input.tenantId);
  if (rows.length === 0) return 'exists';

  await writeAudit(db, {
    tenantId: input.tenantId,
    actorType: 'human',
    actorId: input.actor,
    action: 's1.enabled',
    objectType: 'tenant_systems',
    after: config,
  });
  return 'created';
}

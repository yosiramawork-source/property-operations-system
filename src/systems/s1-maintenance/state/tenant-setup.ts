import { newId } from '../../../shared/ids.ts';
import type { Db } from '../../../platform/state/db.ts';
import {
  assertInboundAddressesFree,
  normalizeInboundAddresses,
  writeAudit,
} from '../../../platform/tenancy/tenant-context.ts';
import { DEFAULT_THRESHOLDS, loadS1Config } from '../domain/system-config.ts';
import { S1_SYSTEM_KEY } from '../system-key.ts';

/**
 * Turns S1 on for a tenant with its inbound addresses (ADR-0011), the reviewed
 * default thresholds (design §6, T-B3), the coordinators who receive alerts,
 * and the page link sent in them. Existing settings are left alone; a change
 * after go-live is deliberate.
 */
export async function enableS1(
  db: Db,
  input: {
    tenantId: string;
    /** Addresses whose mail becomes S1 requests (`tenant_systems.config.inbound_addresses`). */
    inboundAddresses: string[];
    queueUrl: string;
    coordinatorEmails: string[];
    propertyManagerEmails: string[];
    /** The system's own addresses (SELF_ADDRESSES); alerts can never be sent there. */
    selfAddresses?: string[];
    actor: string;
  },
): Promise<'created' | 'exists'> {
  const inboundAddresses = normalizeInboundAddresses(input.inboundAddresses);
  if (inboundAddresses.length === 0) {
    throw new Error('at least one inbound address is required (SELF_ADDRESSES), or no email can be routed to S1 for this tenant');
  }
  if (input.coordinatorEmails.length === 0) {
    throw new Error('at least one coordinator email is required (COORDINATOR_EMAILS): HITL alerts must reach a person');
  }
  // The notifier refuses to mail its own address (no mail loops), so such a
  // coordinator would only be discovered when a run lands in the DLQ. Found in
  // the first real-mailbox test, 15 November 2026.
  const own = new Set((input.selfAddresses ?? []).map((address) => address.toLowerCase()));
  const loops = [...input.coordinatorEmails, ...input.propertyManagerEmails].filter((address) => own.has(address.toLowerCase()));
  if (loops.length > 0) {
    throw new Error(`${loops.join(', ')} is the system's own address (SELF_ADDRESSES): alerts cannot be sent there; use another address or a +alias`);
  }
  await assertInboundAddressesFree(db, { tenantId: input.tenantId, systemKey: S1_SYSTEM_KEY, addresses: inboundAddresses });
  const config = {
    inbound_addresses: inboundAddresses,
    thresholds: DEFAULT_THRESHOLDS,
    queue_url: input.queueUrl,
    coordinator_emails: input.coordinatorEmails,
    property_manager_emails: input.propertyManagerEmails,
  };

  const rows = await db.query(
    `INSERT INTO tenant_systems (id, tenant_id, system_key, config)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, system_key) DO NOTHING
     RETURNING id`,
    [newId('tns'), input.tenantId, S1_SYSTEM_KEY, JSON.stringify(config)],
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

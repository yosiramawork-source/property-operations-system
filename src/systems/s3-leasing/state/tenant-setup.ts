import { newId } from '../../../shared/ids.ts';
import type { Db } from '../../../platform/state/db.ts';
import {
  assertInboundAddressesFree,
  normalizeInboundAddresses,
  readTenantSystemConfig,
  writeAudit,
} from '../../../platform/tenancy/tenant-context.ts';
import { loadS3Config, S3_DEFAULTS, type PortalSender } from '../domain/config.ts';
import { S3_SYSTEM_KEY } from '../system-key.ts';

const S1_KEY = 's1-maintenance';

/**
 * Turns S3 on for a tenant (plan task 2): its own inbound address (ADR-0011),
 * the starting values of schema Â§12, and the S1 address the maintenance
 * redirect points to. S3 needs S1 active for the same tenant, because the
 * property master is S1's (ADR-0014).
 *
 * Safe to run again: existing settings are left alone. The one later change it
 * makes is adding a portal sender that is not there yet, recorded as a dated
 * config change in the audit log (rules Â§6.3).
 */
export async function enableS3(
  db: Db,
  input: {
    tenantId: string;
    inboundAddresses: string[];
    emergencyPhone: string;
    portalSenders?: PortalSender[];
    currency?: string;
    actor: string;
  },
): Promise<{ result: 'created' | 'exists' | 'portal_added'; maintenanceRedirectAddress: string }> {
  const inboundAddresses = normalizeInboundAddresses(input.inboundAddresses);
  if (inboundAddresses.length === 0) throw new Error('at least one inbound address is required, or no email can reach S3');

  const s1 = await db.query<{ status: string; config: { inbound_addresses?: unknown } }>(
    'SELECT status, config FROM tenant_systems WHERE tenant_id = $1 AND system_key = $2',
    [input.tenantId, S1_KEY],
  );
  const s1Addresses = Array.isArray(s1[0]?.config.inbound_addresses) ? (s1[0]!.config.inbound_addresses as string[]) : [];
  if (!s1[0] || s1[0].status !== 'active' || s1Addresses.length === 0) {
    throw new Error('S1 is not active for this tenant: S3 reads S1\'s property master and points maintenance emails to S1\'s address');
  }
  const maintenanceRedirectAddress = s1Addresses[0]!.trim().toLowerCase();
  await assertInboundAddressesFree(db, { tenantId: input.tenantId, systemKey: S3_SYSTEM_KEY, addresses: inboundAddresses });

  const portalSenders = (input.portalSenders ?? []).map((p) => ({ key: p.key, address: p.address.trim().toLowerCase() }));
  const config = {
    ...S3_DEFAULTS,
    inbound_addresses: inboundAddresses,
    portal_senders: portalSenders,
    maintenance_redirect_address: maintenanceRedirectAddress,
    emergency_phone: input.emergencyPhone.trim(),
    ...(input.currency ? { currency: input.currency.toUpperCase() } : {}),
  };

  return db.tx(async (tx) => {
    const rows = await tx.query(
      `INSERT INTO tenant_systems (id, tenant_id, system_key, config)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, system_key) DO NOTHING
       RETURNING id`,
      [newId('tns'), input.tenantId, S3_SYSTEM_KEY, JSON.stringify(config)],
    );
    if (rows.length > 0) {
      await loadS3Config(tx, input.tenantId); // read back through the pipeline's own parser
      await writeAudit(tx, {
        tenantId: input.tenantId,
        actorType: 'human',
        actorId: input.actor,
        action: 's3.enabled',
        objectType: 'tenant_systems',
        after: config,
      });
      return { result: 'created' as const, maintenanceRedirectAddress };
    }

    const current = await readTenantSystemConfig(tx, input.tenantId, S3_SYSTEM_KEY);
    const known = Array.isArray(current.portal_senders) ? (current.portal_senders as PortalSender[]) : [];
    const missing = portalSenders.filter((p) => !known.some((k) => k.address === p.address || k.key === p.key));
    if (missing.length === 0) return { result: 'exists' as const, maintenanceRedirectAddress };
    const next = [...known, ...missing];
    await tx.query(
      `UPDATE tenant_systems SET config = jsonb_set(config, '{portal_senders}', $3::jsonb)
        WHERE tenant_id = $1 AND system_key = $2`,
      [input.tenantId, S3_SYSTEM_KEY, JSON.stringify(next)],
    );
    await loadS3Config(tx, input.tenantId);
    await writeAudit(tx, {
      tenantId: input.tenantId,
      actorType: 'human',
      actorId: input.actor,
      action: 's3.config_changed',
      objectType: 'tenant_systems',
      before: { portal_senders: known },
      after: { portal_senders: next },
    });
    return { result: 'portal_added' as const, maintenanceRedirectAddress };
  });
}

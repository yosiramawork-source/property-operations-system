import { newId } from '../../../shared/ids.ts';
import type { Db } from '../../../platform/state/db.ts';
import {
  assertInboundAddressesFree,
  normalizeInboundAddresses,
  writeAudit,
} from '../../../platform/tenancy/tenant-context.ts';
import { loadS2Config, S2_DEFAULTS } from '../domain/config.ts';
import { S2_SYSTEM_KEY } from '../system-key.ts';

/**
 * Turns S2 on for a tenant: its own inbound addresses (ADR-0011), and the
 * starting values of schema §12. Existing settings are left alone; changing
 * them later is a deliberate, dated config change (S2 rules §6.3).
 */
export async function enableS2(
  db: Db,
  input: {
    tenantId: string;
    inboundAddresses: string[];
    currency?: string;
    autoMatchLimitMinor?: number;
    actor: string;
  },
): Promise<'created' | 'exists'> {
  const inboundAddresses = normalizeInboundAddresses(input.inboundAddresses);
  if (inboundAddresses.length === 0) {
    throw new Error('at least one inbound address is required, or no invoice can reach S2 for this tenant');
  }
  await assertInboundAddressesFree(db, { tenantId: input.tenantId, systemKey: S2_SYSTEM_KEY, addresses: inboundAddresses });
  const config = {
    ...S2_DEFAULTS,
    inbound_addresses: inboundAddresses,
    ...(input.currency ? { currency: input.currency.toUpperCase() } : {}),
    ...(input.autoMatchLimitMinor ? { auto_match_limit_minor: input.autoMatchLimitMinor } : {}),
  };

  const rows = await db.query(
    `INSERT INTO tenant_systems (id, tenant_id, system_key, config)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, system_key) DO NOTHING
     RETURNING id`,
    [newId('tns'), input.tenantId, S2_SYSTEM_KEY, JSON.stringify(config)],
  );
  // Read back through the same parser the pipeline uses, so a bad value fails here.
  await loadS2Config(db, input.tenantId);
  if (rows.length === 0) return 'exists';

  await writeAudit(db, {
    tenantId: input.tenantId,
    actorType: 'human',
    actorId: input.actor,
    action: 's2.enabled',
    objectType: 'tenant_systems',
    after: config,
  });
  return 'created';
}

/**
 * The invoice address for a mailbox: `name+invoices@domain` (ADR-0010 D1). Gmail
 * delivers it to the same inbox, and the router tells the systems apart by it.
 */
export function plusAddress(mailbox: string, tag = 'invoices'): string {
  const [local, domain] = mailbox.trim().toLowerCase().split('@');
  if (!local || !domain) throw new Error('the mailbox address must look like name@domain');
  return `${local.split('+')[0]}+${tag}@${domain}`;
}

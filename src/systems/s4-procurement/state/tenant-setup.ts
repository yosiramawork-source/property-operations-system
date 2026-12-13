import type { Db } from '../../../platform/state/db.ts';
import { assertInboundAddressesFree, normalizeInboundAddresses, writeAudit } from '../../../platform/tenancy/tenant-context.ts';
import { newId } from '../../../shared/ids.ts';
import { loadS4Config, readS4ConfigRaw, S4_DEFAULTS, type OfficeContact } from '../domain/config.ts';
import { S4_SYSTEM_KEY } from '../system-key.ts';

const REQUIRED = ['s1-maintenance', 's2-invoices'] as const;

export type EnableS4Result = 'created' | 'exists' | 'from_set' | 'from_cleared';

/**
 * Turns S4 on for a tenant (plan task 2): its own inbound address (ADR-0011)
 * and the starting values of schema §15. S4 reads S1's work orders and S2's
 * vendor master, so both must be active for the same tenant.
 *
 * Safe to run again: existing settings are left alone. The one later change it
 * makes is `from_address` (`fromAlias`), set after the alias probe of plan task
 * 10 has passed, or cleared with `null`; it is recorded as a dated config change
 * in the audit log (rules §6.3).
 */
export async function enableS4(
  db: Db,
  input: {
    tenantId: string;
    inboundAddresses: string[];
    officeContact: OfficeContact;
    /** `undefined` leaves `from_address` as it is; a string sets it; `null` clears it. */
    fromAlias?: string | null;
    currency?: string;
    actor: string;
  },
): Promise<{ result: EnableS4Result; config: Record<string, unknown> }> {
  const inboundAddresses = normalizeInboundAddresses(input.inboundAddresses);
  if (inboundAddresses.length === 0) throw new Error('at least one inbound address is required, or no vendor email can reach S4');

  for (const key of REQUIRED) {
    const rows = await db.query<{ status: string }>('SELECT status FROM tenant_systems WHERE tenant_id = $1 AND system_key = $2', [input.tenantId, key]);
    if (rows[0]?.status !== 'active') {
      throw new Error(`${key} is not active for this tenant: S4 reads S1's work orders and S2's vendor master`);
    }
  }
  await assertInboundAddressesFree(db, { tenantId: input.tenantId, systemKey: S4_SYSTEM_KEY, addresses: inboundAddresses });

  const fromAlias = input.fromAlias === undefined || input.fromAlias === null ? input.fromAlias : input.fromAlias.trim().toLowerCase();
  const config = {
    ...S4_DEFAULTS,
    inbound_addresses: inboundAddresses,
    office_contact: {
      name: input.officeContact.name.trim(),
      phone: input.officeContact.phone.trim(),
      email: input.officeContact.email.trim().toLowerCase(),
    },
    ...(fromAlias !== undefined ? { from_address: fromAlias } : {}),
    ...(input.currency ? { currency: input.currency.toUpperCase() } : {}),
  };

  return db.tx(async (tx) => {
    const rows = await tx.query(
      `INSERT INTO tenant_systems (id, tenant_id, system_key, config)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, system_key) DO NOTHING
       RETURNING id`,
      [newId('tns'), input.tenantId, S4_SYSTEM_KEY, JSON.stringify(config)],
    );
    if (rows.length > 0) {
      await loadS4Config(tx, input.tenantId); // read back through the pipeline's own parser
      await writeAudit(tx, {
        tenantId: input.tenantId,
        actorType: 'human',
        actorId: input.actor,
        action: 's4.enabled',
        objectType: 'tenant_systems',
        after: config,
      });
      return { result: 'created' as const, config };
    }

    const current = await readS4ConfigRaw(tx, input.tenantId);
    const before = (current.from_address as string | null | undefined) ?? null;
    if (fromAlias === undefined || fromAlias === before) return { result: 'exists' as const, config: current };
    await tx.query(
      `UPDATE tenant_systems SET config = jsonb_set(config, '{from_address}', $3::jsonb)
        WHERE tenant_id = $1 AND system_key = $2`,
      [input.tenantId, S4_SYSTEM_KEY, JSON.stringify(fromAlias)],
    );
    await loadS4Config(tx, input.tenantId); // refuses an alias that is not one of S4's own addresses
    await writeAudit(tx, {
      tenantId: input.tenantId,
      actorType: 'human',
      actorId: input.actor,
      action: 's4.config_changed',
      objectType: 'tenant_systems',
      before: { from_address: before },
      after: { from_address: fromAlias },
    });
    return { result: fromAlias === null ? ('from_cleared' as const) : ('from_set' as const), config: { ...current, from_address: fromAlias } };
  });
}

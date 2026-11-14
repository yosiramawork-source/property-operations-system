import type { Db } from '../state/db.ts';
import { writeAudit } from './tenant-context.ts';

export type TenantInput = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  monthlyLlmCostUsd: number;
  inboundAddresses: string[];
  actor: string;
};

/**
 * Creates the tenant row a real client needs, and nothing else: no sample
 * properties (scripts/seed-dev.ts is for laptops). Running it again changes
 * nothing; an existing tenant is reported, never overwritten.
 */
export async function createTenant(db: Db, input: TenantInput): Promise<'created' | 'exists'> {
  if (input.inboundAddresses.length === 0) {
    throw new Error('at least one inbound address is required (SELF_ADDRESSES), or no email can be routed to this tenant');
  }
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(input.slug)) {
    throw new Error('slug must be 2-63 lowercase letters, digits or dashes');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: input.timezone });
  } catch {
    throw new Error(`unknown timezone: ${input.timezone}`);
  }

  const rows = await db.query(
    `INSERT INTO tenants (id, name, slug, timezone, locale, monthly_llm_cost_limit_usd, settings)
     VALUES ($1, $2, $3, $4, 'en', $5, $6)
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [
      input.id,
      input.name,
      input.slug,
      input.timezone,
      input.monthlyLlmCostUsd,
      JSON.stringify({ inbound_addresses: input.inboundAddresses.map((address) => address.toLowerCase()) }),
    ],
  );
  if (rows.length === 0) return 'exists';

  await writeAudit(db, {
    tenantId: input.id,
    actorType: 'human',
    actorId: input.actor,
    action: 'tenant.created',
    objectType: 'tenants',
    objectId: input.id,
    after: { name: input.name, slug: input.slug, timezone: input.timezone, inbound_addresses: input.inboundAddresses },
  });
  return 'created';
}

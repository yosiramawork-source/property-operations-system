import type { Db } from '../state/db.ts';
import { writeAudit } from './tenant-context.ts';

export type TenantInput = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  monthlyLlmCostUsd: number;
  actor: string;
};

/**
 * Creates the tenant row a real client needs, and nothing else: no sample
 * properties (scripts/seed-dev.ts is for laptops). Running it again changes
 * nothing; an existing tenant is reported, never overwritten.
 *
 * Inbound addresses are not set here: each system owns its own and receives
 * them when it is switched on for the tenant (ADR-0011).
 */
export async function createTenant(db: Db, input: TenantInput): Promise<'created' | 'exists'> {
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(input.slug)) {
    throw new Error('slug must be 2-63 lowercase letters, digits or dashes');
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: input.timezone });
  } catch {
    throw new Error(`unknown timezone: ${input.timezone}`);
  }

  const rows = await db.query(
    `INSERT INTO tenants (id, name, slug, timezone, locale, monthly_llm_cost_limit_usd)
     VALUES ($1, $2, $3, $4, 'en', $5)
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [input.id, input.name, input.slug, input.timezone, input.monthlyLlmCostUsd],
  );
  if (rows.length === 0) return 'exists';

  await writeAudit(db, {
    tenantId: input.id,
    actorType: 'human',
    actorId: input.actor,
    action: 'tenant.created',
    objectType: 'tenants',
    objectId: input.id,
    after: { name: input.name, slug: input.slug, timezone: input.timezone },
  });
  return 'created';
}

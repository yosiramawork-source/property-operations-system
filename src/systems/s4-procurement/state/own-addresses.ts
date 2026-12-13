import type { Queryable } from '../../../platform/state/db.ts';

/**
 * Every address this deployment receives mail on: the platform's own
 * addresses and every system's inbound addresses, of every tenant. A vendor
 * address that is one of these (or a plus-variant of one) is refused, so S4
 * can never send a request for quotes into its own mailbox.
 */
export async function ownAddresses(db: Queryable, selfAddresses: readonly string[]): Promise<string[]> {
  const rows = await db.query<{ address: string }>(
    `SELECT DISTINCT lower(addr) AS address
       FROM tenant_systems ts,
            jsonb_array_elements_text(CASE WHEN jsonb_typeof(ts.config -> 'inbound_addresses') = 'array'
                                           THEN ts.config -> 'inbound_addresses' ELSE '[]'::jsonb END) AS addr`,
  );
  return [...new Set([...selfAddresses.map((a) => a.toLowerCase()), ...rows.map((r) => r.address)])];
}

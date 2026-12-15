/**
 * Platform-side tenant context. Config values that only one system
 * understands stay in `tenant_systems.config` and are parsed by that system's
 * code — the platform never imports a system (context/architecture.md §2).
 * The one key the platform reads there is `inbound_addresses` (ADR-0011).
 */
import { RETRY_DELAYS_MS } from '../orchestration/run-state.ts';
import type { Db } from '../state/db.ts';
import { newId } from '../../shared/ids.ts';

export type TenantContext = {
  tenantId: string;
  systemKey: string;
  locale: string;
  timezone: string;
  limits: { monthlyLlmCostUsd: number; maxRetries: number };
};

type TenantRow = {
  id: string;
  locale: string;
  timezone: string;
  status: string;
  monthly_llm_cost_limit_usd: string | null;
};

/** One retry per step of the schedule (orchestration/run-state.ts), then the DLQ. */
const DEFAULT_MAX_RETRIES = RETRY_DELAYS_MS.length;
const DEFAULT_LLM_LIMIT_USD = 50;

function toContext(row: TenantRow, systemKey: string): TenantContext {
  const limit = row.monthly_llm_cost_limit_usd === null ? DEFAULT_LLM_LIMIT_USD : Number(row.monthly_llm_cost_limit_usd);
  return {
    tenantId: row.id,
    systemKey,
    locale: row.locale,
    timezone: row.timezone,
    limits: { monthlyLlmCostUsd: limit, maxRetries: DEFAULT_MAX_RETRIES },
  };
}

export async function getTenantContext(
  db: Db,
  tenantId: string,
  systemKey: string,
): Promise<TenantContext | null> {
  const rows = await db.query<TenantRow>(
    `SELECT id, locale, timezone, status, monthly_llm_cost_limit_usd
       FROM tenants WHERE id = $1 AND status = 'active'`,
    [tenantId],
  );
  const row = rows[0];
  return row ? toContext(row, systemKey) : null;
}

/** Trimmed, lower-case, without repeats: the form addresses are stored and compared in. */
export function normalizeInboundAddresses(addresses: readonly string[]): string[] {
  return [...new Set(addresses.map((address) => address.trim().toLowerCase()).filter((address) => address !== ''))];
}

/** The tenant and the system that own one inbound address. */
export type InboundRoute = { tenant: TenantContext; systemKey: string; address: string };

/**
 * Maps an inbound address to the one (tenant, system) pair that owns it, from
 * `tenant_systems.config.inbound_addresses` (ADR-0011). No match returns null;
 * a match on more than one pair is a configuration error, never a guess.
 */
export async function resolveInboundAddress(db: Db, address: string): Promise<InboundRoute | null> {
  const normalized = address.trim().toLowerCase();
  if (normalized === '') return null;

  const rows = await db.query<TenantRow & { system_key: string }>(
    `SELECT t.id, t.locale, t.timezone, t.status, t.monthly_llm_cost_limit_usd, ts.system_key
       FROM tenant_systems ts
       JOIN tenants t ON t.id = ts.tenant_id
      WHERE t.status = 'active'
        AND ts.status = 'active'
        AND EXISTS (
          -- CASE, not AND: SQL does not promise to check the type first, and
          -- jsonb_array_elements_text fails on anything that is not an array.
          SELECT 1
            FROM jsonb_array_elements_text(
                   CASE WHEN jsonb_typeof(ts.config -> 'inbound_addresses') = 'array'
                        THEN ts.config -> 'inbound_addresses' ELSE '[]'::jsonb END
                 ) AS addr
           WHERE lower(addr) = $1
        )`,
    [normalized],
  );

  if (rows.length > 1) {
    const owners = rows.map((row) => `${row.id}/${row.system_key}`).join(', ');
    throw new Error(
      `inbound address ${normalized} belongs to ${rows.length} tenant systems (${owners}); ` +
        'fix tenant_systems.config.inbound_addresses before processing mail',
    );
  }
  const row = rows[0];
  return row ? { tenant: toContext(row, row.system_key), systemKey: row.system_key, address: normalized } : null;
}

/**
 * Refuses addresses that another (tenant, system) pair already owns, so a
 * conflict is found when a system is switched on, not when mail stops moving.
 * Paused systems count too: resuming one must not create a conflict.
 */
export async function assertInboundAddressesFree(
  db: Db,
  input: { tenantId: string; systemKey: string; addresses: readonly string[] },
): Promise<void> {
  const addresses = normalizeInboundAddresses(input.addresses);
  if (addresses.length === 0) return;
  const taken = await db.query<{ tenant_id: string; system_key: string; address: string }>(
    `SELECT ts.tenant_id, ts.system_key, lower(addr) AS address
       FROM tenant_systems ts,
            jsonb_array_elements_text(
              CASE WHEN jsonb_typeof(ts.config -> 'inbound_addresses') = 'array'
                   THEN ts.config -> 'inbound_addresses' ELSE '[]'::jsonb END
            ) AS addr
      WHERE lower(addr) = ANY($1::text[])
        AND NOT (ts.tenant_id = $2 AND ts.system_key = $3)`,
    [addresses, input.tenantId, input.systemKey],
  );
  if (taken.length > 0) {
    const detail = taken.map((row) => `${row.address} (${row.tenant_id}/${row.system_key})`).join(', ');
    throw new Error(`inbound address already in use: ${detail}; one address belongs to exactly one tenant system`);
  }
}

export async function readTenantSystemConfig(
  db: Db,
  tenantId: string,
  systemKey: string,
): Promise<Record<string, unknown>> {
  const rows = await db.query<{ config: Record<string, unknown> }>(
    'SELECT config FROM tenant_systems WHERE tenant_id = $1 AND system_key = $2',
    [tenantId, systemKey],
  );
  return rows[0]?.config ?? {};
}

export type AuditEntry = {
  tenantId: string;
  actorType: 'system' | 'human';
  actorId?: string | null;
  action: string;
  objectType?: string | null;
  objectId?: string | null;
  before?: unknown;
  after?: unknown;
  runId?: string | null;
};

/** Append-only: the database rejects UPDATE/DELETE on this table. */
export async function writeAudit(db: Db, entry: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, object_type, object_id, before, after, run_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      newId('aud'),
      entry.tenantId,
      entry.actorType,
      entry.actorId ?? null,
      entry.action,
      entry.objectType ?? null,
      entry.objectId ?? null,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      entry.runId ?? null,
    ],
  );
}

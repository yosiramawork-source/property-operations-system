/**
 * Platform-side tenant context. Config values that only S1 understands stay
 * in `tenant_systems.config` and are parsed by S1 code — the platform never
 * imports a system (context/architecture.md §2).
 */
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
  settings: { inbound_addresses?: string[] };
};

const DEFAULT_MAX_RETRIES = 3;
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
    `SELECT id, locale, timezone, status, monthly_llm_cost_limit_usd, settings
       FROM tenants WHERE id = $1 AND status = 'active'`,
    [tenantId],
  );
  const row = rows[0];
  return row ? toContext(row, systemKey) : null;
}

/**
 * Maps an inbound address to exactly one tenant. No match, or a match on more
 * than one tenant, is a configuration error — never a guess.
 */
export async function resolveTenantByInboundAddress(
  db: Db,
  address: string,
  systemKey: string,
): Promise<TenantContext | null> {
  const normalized = address.trim().toLowerCase();
  if (normalized === '') return null;

  const rows = await db.query<TenantRow>(
    `SELECT t.id, t.locale, t.timezone, t.status, t.monthly_llm_cost_limit_usd, t.settings
       FROM tenants t
       JOIN tenant_systems ts ON ts.tenant_id = t.id AND ts.system_key = $2 AND ts.status = 'active'
      WHERE t.status = 'active'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(t.settings->'inbound_addresses') AS addr
           WHERE lower(addr) = $1
        )`,
    [normalized, systemKey],
  );

  if (rows.length > 1) {
    throw new Error(
      `inbound address ${normalized} belongs to ${rows.length} tenants; fix settings.inbound_addresses before processing mail`,
    );
  }
  const row = rows[0];
  return row ? toContext(row, systemKey) : null;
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

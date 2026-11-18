/**
 * Shared test database helpers. Tests run against a real PostgreSQL 16
 * (docker compose up -d postgres); nothing is simulated at the database layer.
 */
import { createDb, type Db } from '../db.ts';
import { applyMigrations } from '../migrations.ts';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://operator:operator_local_dev@localhost:5433/operator_platform_test';

let migrated: Promise<void> | null = null;

export async function testDb(): Promise<Db> {
  const db = createDb(TEST_DATABASE_URL);
  if (migrated === null) {
    const migrationDb = createDb(TEST_DATABASE_URL);
    migrated = applyMigrations(migrationDb)
      .then(() => migrationDb.close())
      .catch(async (error: unknown) => {
        await migrationDb.close();
        migrated = null;
        throw error;
      });
  }
  await migrated;
  return db;
}

/** Empties every tenant-scoped table; migrations stay applied. */
export async function resetDb(db: Db): Promise<void> {
  // erasure_log, worker_heartbeats and ops_alert_state have no tenant FK on
  // purpose, so they are not reached by the cascade and must be truncated explicitly.
  await db.query('TRUNCATE tenants, erasure_log, worker_heartbeats, ops_alert_state, mail_poller_status CASCADE');
}

export type TenantSeed = {
  id: string;
  inboundAddresses?: string[];
  locale?: string;
  llmCostLimitUsd?: number | null;
  thresholds?: Record<string, number>;
};

/** A tenant with S1 switched on; the inbound addresses belong to S1's row (ADR-0011). */
export async function seedTenant(db: Db, seed: TenantSeed): Promise<void> {
  await db.query(
    `INSERT INTO tenants (id, name, slug, timezone, locale, monthly_llm_cost_limit_usd)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      seed.id,
      `Tenant ${seed.id}`,
      seed.id.toLowerCase(),
      'Australia/Sydney',
      seed.locale ?? 'en',
      seed.llmCostLimitUsd === undefined ? 50 : seed.llmCostLimitUsd,
    ],
  );
  await db.query(
    `INSERT INTO tenant_systems (id, tenant_id, system_key, config) VALUES ($1, $2, $3, $4)`,
    [
      `tns_${seed.id}`,
      seed.id,
      's1-maintenance',
      JSON.stringify({
        inbound_addresses: seed.inboundAddresses ?? ['maintenance@example.com'],
        thresholds: seed.thresholds ?? {},
      }),
    ],
  );
}

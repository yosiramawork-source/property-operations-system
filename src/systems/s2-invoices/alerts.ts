import type { Alert } from '../../platform/observability/metrics.ts';
import type { Db } from '../../platform/state/db.ts';
import { parseS2Config } from './domain/config.ts';
import { S2_SYSTEM_KEY } from './system-key.ts';

/** The columns S2 relies on in S1's contract view (schema §10). */
export const CONTRACT_COLUMNS = [
  'tenant_id',
  'request_id',
  'reference_code',
  'request_status',
  'request_opened_at',
  'property_id',
  'property_label',
  'unit_reference',
  'work_order_id',
  'work_order_status',
  'assignee_type',
  'assignee_ref',
  'work_order_completed_at',
] as const;

/** Missing columns of s1_work_order_lookup_v1; an empty list means the contract holds. */
export async function missingContractColumns(db: Db): Promise<string[]> {
  const rows = await db.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 's1_work_order_lookup_v1'`,
  );
  const present = new Set(rows.map((row) => row.column_name));
  return CONTRACT_COLUMNS.filter((column) => !present.has(column));
}

/**
 * S2's alerts (design §14), added to the platform's by scripts/alerts.ts:
 * a review queue nobody works, a vendor master that is empty, and S1's read
 * contract gone. Only tenants with S2 switched on are looked at.
 */
export async function checkS2Alerts(db: Db, now: Date): Promise<Alert[]> {
  const tenants = await db.query<{ tenant_id: string; config: unknown }>(
    `SELECT ts.tenant_id, ts.config FROM tenant_systems ts JOIN tenants t ON t.id = ts.tenant_id
      WHERE ts.system_key = $1 AND ts.status = 'active' AND t.status = 'active'`,
    [S2_SYSTEM_KEY],
  );
  if (tenants.length === 0) return [];
  const alerts: Alert[] = [];

  const missing = await missingContractColumns(db);
  if (missing.length > 0) {
    alerts.push({
      code: 's2_contract_broken',
      severity: 'critical',
      detail: `s1_work_order_lookup_v1 is missing ${missing.join(', ')}: no invoice can be matched`,
    });
  }

  for (const tenant of tenants) {
    let alertHours = 48;
    try {
      alertHours = parseS2Config(tenant.config).reviewAlertHours;
    } catch (error) {
      alerts.push({ code: 's2_config_invalid', severity: 'critical', detail: `${tenant.tenant_id}: ${(error as Error).message}` });
    }
    const vendors = await db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM s2_vendors WHERE tenant_id = $1 AND is_active',
      [tenant.tenant_id],
    );
    if (Number(vendors[0]!.count) === 0) {
      alerts.push({
        code: 's2_vendor_master_empty',
        severity: 'critical',
        detail: `${tenant.tenant_id}: no active vendor; every invoice will wait as unknown_vendor`,
      });
    }
    const backlog = await db.query<{ open: string; oldest_hours: string | null }>(
      `SELECT count(*)::text AS open, EXTRACT(EPOCH FROM ($2::timestamptz - min(h.created_at))) / 3600 AS oldest_hours
         FROM hitl_tasks h JOIN workflow_runs wr ON wr.id = h.run_id AND wr.system_key = $3
        WHERE h.tenant_id = $1 AND h.decision IS NULL AND h.decided_at IS NULL`,
      [tenant.tenant_id, now, S2_SYSTEM_KEY],
    );
    const oldest = backlog[0]!.oldest_hours === null ? 0 : Number(backlog[0]!.oldest_hours);
    if (oldest > alertHours) {
      alerts.push({
        code: 's2_review_backlog',
        severity: 'warn',
        detail: `${tenant.tenant_id}: ${backlog[0]!.open} invoice(s) waiting for review, oldest ${oldest.toFixed(1)}h (limit ${alertHours}h)`,
      });
    }
  }
  return alerts;
}

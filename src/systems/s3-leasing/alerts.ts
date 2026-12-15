import type { Alert } from '../../platform/observability/metrics.ts';
import type { Db } from '../../platform/state/db.ts';
import { parseS3Config, s3ConfigProblems, type S3Config } from './domain/config.ts';
import { contractProblems } from './state/property-lookup.ts';
import { S3_SYSTEM_KEY } from './system-key.ts';

/**
 * S3's six alerts (design §13), added to the platform's by scripts/alerts.ts
 * (npm run alerts). Only tenants with S3 switched on are looked at.
 */
export async function checkS3Alerts(db: Db, now: Date): Promise<Alert[]> {
  const tenants = await db.query<{ tenant_id: string; config: unknown }>(
    `SELECT ts.tenant_id, ts.config FROM tenant_systems ts JOIN tenants t ON t.id = ts.tenant_id
      WHERE ts.system_key = $1 AND ts.status = 'active' AND t.status = 'active'`,
    [S3_SYSTEM_KEY],
  );
  if (tenants.length === 0) return [];
  const alerts: Alert[] = [];

  const contract = await contractProblems(db);
  if (contract.length > 0) {
    alerts.push({ code: 's3_contract_broken', severity: 'critical', detail: `s1_property_lookup_v1: ${contract.join('; ')}. No unit can be matched or imported` });
  }

  for (const tenant of tenants) {
    const problems = s3ConfigProblems(tenant.config);
    if (problems.length > 0) {
      alerts.push({ code: 's3_config_invalid', severity: 'critical', detail: `${tenant.tenant_id}: ${problems.join('; ')}` });
      continue;
    }
    const config: S3Config = parseS3Config(tenant.config);

    const uncontacted = await db.query<{ count: string; oldest_hours: string | null }>(
      `SELECT count(*)::text AS count, EXTRACT(EPOCH FROM ($2::timestamptz - min(created_at))) / 3600 AS oldest_hours
         FROM s3_leads WHERE tenant_id = $1 AND status = 'new' AND created_at < $2::timestamptz - make_interval(hours => $3)`,
      [tenant.tenant_id, now, config.contactAlertHours],
    );
    if (Number(uncontacted[0]!.count) > 0) {
      alerts.push({
        code: 's3_lead_uncontacted',
        severity: 'warn',
        detail: `${tenant.tenant_id}: ${uncontacted[0]!.count} new lead(s) not contacted for more than ${config.contactAlertHours}h, oldest ${Number(uncontacted[0]!.oldest_hours).toFixed(1)}h`,
      });
    }

    // Refused or bounced (ADR-0019): the prospect heard nothing, and only a call reaches them.
    const unheard = await db.query<{ reference_code: string }>(
      `SELECT l.reference_code FROM s3_leads l
        WHERE l.tenant_id = $1 AND l.status = 'new'
          AND EXISTS (SELECT 1 FROM s3_notifications n WHERE n.tenant_id = l.tenant_id AND n.lead_id = l.id AND n.status = 'undeliverable')
          AND NOT EXISTS (SELECT 1 FROM s3_notifications n WHERE n.tenant_id = l.tenant_id AND n.lead_id = l.id AND n.status IN ('sent','delivered'))
        ORDER BY l.reference_code`,
      [tenant.tenant_id],
    );
    if (unheard.length > 0) {
      const names = unheard.slice(0, 5).map((lead) => lead.reference_code).join(', ');
      alerts.push({
        code: 's3_reply_undelivered',
        severity: 'warn',
        detail: `${tenant.tenant_id}: our reply did not reach ${unheard.length} new lead(s): ${names}${unheard.length > 5 ? ` and ${unheard.length - 5} more` : ''}; call them`,
      });
    }

    const backlog = await db.query<{ open: string; oldest_hours: string | null }>(
      `SELECT count(*)::text AS open, EXTRACT(EPOCH FROM ($2::timestamptz - min(h.created_at))) / 3600 AS oldest_hours
         FROM hitl_tasks h JOIN workflow_runs wr ON wr.id = h.run_id AND wr.system_key = $3
        WHERE h.tenant_id = $1 AND h.decision IS NULL AND h.decided_at IS NULL`,
      [tenant.tenant_id, now, S3_SYSTEM_KEY],
    );
    const oldest = backlog[0]!.oldest_hours === null ? 0 : Number(backlog[0]!.oldest_hours);
    if (oldest > config.reviewAlertHours) {
      alerts.push({
        code: 's3_review_backlog',
        severity: 'warn',
        detail: `${tenant.tenant_id}: ${backlog[0]!.open} leasing email(s) waiting for review, oldest ${oldest.toFixed(1)}h (limit ${config.reviewAlertHours}h)`,
      });
    }

    const listings = await db.query<{ last: Date | null; listed: string }>(
      `SELECT (SELECT max(applied_at) FROM s3_listing_imports WHERE tenant_id = $1) AS last,
              (SELECT count(*)::text FROM s3_listings WHERE tenant_id = $1 AND status = 'listed') AS listed`,
      [tenant.tenant_id],
    );
    const last = listings[0]!.last;
    const ageDays = last ? (now.getTime() - new Date(last).getTime()) / 86_400_000 : null;
    const why =
      last === null ? 'no vacancy list was ever imported'
      : ageDays! > config.listingStaleDays ? `the last import is ${ageDays!.toFixed(1)} days old (limit ${config.listingStaleDays})`
      : Number(listings[0]!.listed) === 0 ? 'no unit is listed'
      : null;
    if (why) {
      alerts.push({ code: 's3_listings_stale', severity: 'warn', detail: `${tenant.tenant_id}: ${why}; replies go out without unit facts` });
    }
  }
  return alerts;
}

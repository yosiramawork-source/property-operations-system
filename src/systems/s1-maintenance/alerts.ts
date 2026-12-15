import type { Alert } from '../../platform/observability/metrics.ts';
import type { Db } from '../../platform/state/db.ts';
import { S1_SYSTEM_KEY } from './system-key.ts';

/** How long an alert about a coordinator email stays on. */
const OFFICE_ALERT_HOURS = 24;

const named = (codes: readonly string[]): string => `${codes.slice(0, 5).join(', ')}${codes.length > 5 ? ` and ${codes.length - 5} more` : ''}`;

/**
 * S1's alert on emails that did not arrive (ADR-0019), added to the platform's
 * by scripts/alerts.ts. It looks at `undeliverable`, so it covers both a
 * recipient the server refused at once and one that bounced later.
 *
 * Critical when the office itself missed an email, because then nobody knows
 * about the request. Warn when a tenant did not get our answer: they believe
 * nobody is coming, and only a phone call fixes that. The warning ends when the
 * request is assigned, because a person has then taken it over.
 */
export async function checkS1Alerts(db: Db, now: Date): Promise<Alert[]> {
  const rows = await db.query<{ tenant_id: string; reference_code: string; office: boolean }>(
    `SELECT DISTINCT n.tenant_id, r.reference_code, n.template_key IN ('coordinator_alert','emergency_alert') AS office
       FROM s1_notifications n
       JOIN s1_requests r ON r.id = n.request_id AND r.tenant_id = n.tenant_id
       JOIN tenants t ON t.id = n.tenant_id AND t.status = 'active'
       JOIN tenant_systems ts ON ts.tenant_id = n.tenant_id AND ts.system_key = $1 AND ts.status = 'active'
      WHERE n.status = 'undeliverable'
        AND CASE WHEN n.template_key IN ('coordinator_alert','emergency_alert')
              THEN GREATEST(n.created_at, (SELECT max(e.created_at) FROM s1_request_events e
                                            WHERE e.request_id = n.request_id AND e.reason = 'email_bounced'
                                              AND e.payload->>'notification_id' = n.id))
                   > $2::timestamptz - make_interval(hours => $3)
              ELSE r.status IN ('new','needs_info','triage_ready','awaiting_assignment')
            END
      ORDER BY n.tenant_id, r.reference_code`,
    [S1_SYSTEM_KEY, now, OFFICE_ALERT_HOURS],
  );
  const alerts: Alert[] = [];
  for (const tenantId of new Set(rows.map((row) => row.tenant_id))) {
    const codes = (office: boolean): string[] => rows.filter((row) => row.tenant_id === tenantId && row.office === office).map((row) => row.reference_code);
    const office = codes(true);
    if (office.length > 0) {
      alerts.push({
        code: 's1_office_unreachable',
        severity: 'critical',
        detail: `${tenantId}: the coordinator did not receive our email about ${named(office)}; check COORDINATOR_EMAILS and open these requests now`,
      });
    }
    const reporters = codes(false);
    if (reporters.length > 0) {
      alerts.push({
        code: 's1_reporter_unreachable',
        severity: 'warn',
        detail: `${tenantId}: our reply did not reach the reporter of ${named(reporters)}; call them`,
      });
    }
  }
  return alerts;
}

import type { Db } from '../../platform/state/db.ts';
import { parseS3Config } from './domain/config.ts';
import { S3_SYSTEM_KEY } from './system-key.ts';

/**
 * S3's numbers for a window (PRD §8, design §13). Numbers only; reading them is
 * a separate step. Lead counts by status are moved by people: in the laptop
 * phase that is the owner, not a market, and the report says so.
 */
export type S3WeeklyNumbers = {
  inquiries: { direct: number; portal: number };
  newLeads: number;
  replies: number;
  repliesWithin2Min: number;
  replyP95Seconds: number | null;
  repliesWithFacts: number;
  withoutFactsWhy: Record<string, number>;
  contactMedianHours: number | null;
  attachedToExisting: number;
  redirects: number;
  reviewOpenNow: number;
  leadsByStatus: Record<string, number>;
  lostReasons: Record<string, number>;
  llmCostPerInquiryUsd: number | null;
};

export async function s3WeeklyNumbers(db: Db, input: { tenantId: string; from: Date; to: Date }): Promise<S3WeeklyNumbers> {
  const params = [input.tenantId, input.from, input.to];
  const [channels, leads, replies, why, contact, existing, redirects, open, byStatus, lost, cost] = await Promise.all([
    db.query<{ channel: string; count: string }>(
      `SELECT channel, count(*)::text AS count FROM s3_inquiries WHERE tenant_id = $1 AND received_at >= $2 AND received_at < $3 GROUP BY channel`,
      params,
    ),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM s3_leads WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3`, params),
    db.query<{ total: string; fast: string; p95: string | null; facts: string }>(
      `SELECT count(*)::text AS total,
              count(*) FILTER (WHERE n.sent_at - i.received_at <= interval '2 minutes')::text AS fast,
              (percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (n.sent_at - i.received_at))))::text AS p95,
              count(*) FILTER (WHERE n.template_key = 'lead_ack_listing')::text AS facts
         FROM s3_notifications n JOIN s3_inquiries i ON i.id = n.inquiry_id AND i.tenant_id = n.tenant_id
        WHERE n.tenant_id = $1 AND n.template_key LIKE 'lead_ack_%' AND n.status IN ('sent','delivered') AND n.sent_at >= $2 AND n.sent_at < $3`,
      params,
    ),
    db.query<{ why: string; count: string }>(
      `SELECT CASE WHEN n.template_key = 'lead_ack_not_listed' THEN 'not_listed'
                   WHEN i.listing_match = 'matched' OR i.listing_match = 'not_listed' THEN 'stale'
                   ELSE COALESCE(i.listing_match, 'unknown') END AS why, count(*)::text AS count
         FROM s3_notifications n JOIN s3_inquiries i ON i.id = n.inquiry_id AND i.tenant_id = n.tenant_id
        WHERE n.tenant_id = $1 AND n.template_key IN ('lead_ack_general','lead_ack_not_listed') AND n.status IN ('sent','delivered')
          AND n.sent_at >= $2 AND n.sent_at < $3
        GROUP BY 1 ORDER BY 2 DESC`,
      params,
    ),
    db.query<{ median: string | null }>(
      `SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (first_contact_at - created_at)) / 3600))::text AS median
         FROM s3_leads WHERE tenant_id = $1 AND first_contact_at >= $2 AND first_contact_at < $3`,
      params,
    ),
    db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM s3_inquiries WHERE tenant_id = $1 AND lead_link_reason IN ('thread','same_email') AND received_at >= $2 AND received_at < $3`,
      params,
    ),
    db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM s3_notifications WHERE tenant_id = $1 AND template_key = 'maintenance_redirect' AND status IN ('sent','delivered') AND sent_at >= $2 AND sent_at < $3`,
      params,
    ),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM s3_inquiries WHERE tenant_id = $1 AND status = 'needs_review'`, [input.tenantId]),
    db.query<{ status: string; count: string }>(`SELECT status, count(*)::text AS count FROM s3_leads WHERE tenant_id = $1 GROUP BY status`, [input.tenantId]),
    db.query<{ reason: string; count: string }>(
      `SELECT lost_reason AS reason, count(*)::text AS count FROM s3_leads WHERE tenant_id = $1 AND status = 'lost' AND closed_at >= $2 AND closed_at < $3 GROUP BY lost_reason`,
      params,
    ),
    db.query<{ cost: string; runs: string }>(
      `SELECT COALESCE(sum(l.cost_usd), 0)::text AS cost, count(DISTINCT l.run_id)::text AS runs
         FROM llm_calls l JOIN workflow_runs r ON r.id = l.run_id AND r.system_key = $4
        WHERE l.tenant_id = $1 AND l.created_at >= $2 AND l.created_at < $3`,
      [...params, S3_SYSTEM_KEY],
    ),
  ]);
  const r = replies[0]!;
  const runs = Number(cost[0]!.runs);
  const map = (rows: { count: string }[], key: (row: never) => string): Record<string, number> =>
    Object.fromEntries(rows.map((row) => [key(row as never), Number(row.count)]));
  return {
    inquiries: { direct: Number(channels.find((c) => c.channel === 'direct')?.count ?? 0), portal: Number(channels.find((c) => c.channel === 'portal')?.count ?? 0) },
    newLeads: Number(leads[0]!.count),
    replies: Number(r.total),
    repliesWithin2Min: Number(r.fast),
    replyP95Seconds: r.p95 === null ? null : Number(r.p95),
    repliesWithFacts: Number(r.facts),
    withoutFactsWhy: map(why, (row: { why: string }) => row.why),
    contactMedianHours: contact[0]?.median === null || contact[0]?.median === undefined ? null : Number(contact[0].median),
    attachedToExisting: Number(existing[0]!.count),
    redirects: Number(redirects[0]!.count),
    reviewOpenNow: Number(open[0]!.count),
    leadsByStatus: map(byStatus, (row: { status: string }) => row.status),
    lostReasons: map(lost, (row: { reason: string }) => row.reason),
    llmCostPerInquiryUsd: runs === 0 ? null : Number((Number(cost[0]!.cost) / runs).toFixed(6)),
  };
}

export function renderS3Weekly(n: S3WeeklyNumbers): string {
  const pct = (part: number, whole: number): string => (whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(1)}%`);
  const list = (values: Record<string, number>): string => Object.entries(values).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  const rows: [string, string, string][] = [
    ['Leasing emails (direct / portal)', `${n.inquiries.direct} / ${n.inquiries.portal}`, ''],
    ['New leads', String(n.newLeads), ''],
    ['Replies sent', String(n.replies), ''],
    ['Replies within 2 minutes', `${n.repliesWithin2Min} (${pct(n.repliesWithin2Min, n.replies)})`, 'target >= 95% (AC-8)'],
    ['Reply time p95 (s)', n.replyP95Seconds === null ? 'n/a' : n.replyP95Seconds.toFixed(0), ''],
    ['Replies with unit facts', `${n.repliesWithFacts} (${pct(n.repliesWithFacts, n.replies)})`, `without facts: ${list(n.withoutFactsWhy)}`],
    ['Time to first contact, median (h)', n.contactMedianHours === null ? 'n/a' : n.contactMedianHours.toFixed(1), ''],
    ['Emails joined to an open lead', String(n.attachedToExisting), 'duplicate leads prevented'],
    ['Repair redirects sent', String(n.redirects), ''],
    ['Waiting for review now', String(n.reviewOpenNow), ''],
    ['LLM cost per email (USD)', n.llmCostPerInquiryUsd === null ? 'n/a' : n.llmCostPerInquiryUsd.toFixed(4), ''],
  ];
  const width = Math.max(...rows.map((row) => row[0].length));
  return [
    'S3 leasing',
    ...rows.map(([label, value, note]) => `${label.padEnd(width)}  ${value}  ${note}`.trimEnd()),
    `Leads by status (SIMULATION: moved by the owner, not by a market): ${list(n.leadsByStatus)}`,
    `Lost reasons: ${list(n.lostReasons)}`,
  ].join('\n');
}

/** The metrics of design §13, now, for /internal/leasing/metrics. */
export async function s3Metrics(db: Db, tenantId: string, now: Date = new Date()): Promise<Record<string, unknown>> {
  const [inquiries, leads, review, uncontacted, ratio] = await Promise.all([
    db.query<{ status: string; channel: string; count: string }>(`SELECT status, channel, count(*)::text AS count FROM s3_inquiries WHERE tenant_id = $1 GROUP BY 1, 2`, [tenantId]),
    db.query<{ status: string; count: string }>(`SELECT status, count(*)::text AS count FROM s3_leads WHERE tenant_id = $1 GROUP BY 1`, [tenantId]),
    db.query<{ open: string; oldest: string | null }>(
      `SELECT count(*)::text AS open, (EXTRACT(EPOCH FROM ($2::timestamptz - min(h.created_at))) / 3600)::text AS oldest
         FROM hitl_tasks h JOIN workflow_runs r ON r.id = h.run_id AND r.system_key = $3
        WHERE h.tenant_id = $1 AND h.decision IS NULL AND h.decided_at IS NULL`,
      [tenantId, now, S3_SYSTEM_KEY],
    ),
    db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM s3_leads l JOIN tenant_systems ts ON ts.tenant_id = l.tenant_id AND ts.system_key = $3
        WHERE l.tenant_id = $1 AND l.status = 'new' AND l.created_at < $2::timestamptz - make_interval(hours => COALESCE((ts.config->>'contact_alert_hours')::int, 4))`,
      [tenantId, now, S3_SYSTEM_KEY],
    ),
    db.query<{ total: string; facts: string; existing: string; cost: string }>(
      `SELECT (SELECT count(*) FROM s3_notifications WHERE tenant_id = $1 AND template_key LIKE 'lead_ack_%' AND status IN ('sent','delivered'))::text AS total,
              (SELECT count(*) FROM s3_notifications WHERE tenant_id = $1 AND template_key = 'lead_ack_listing' AND status IN ('sent','delivered'))::text AS facts,
              (SELECT count(*) FROM s3_inquiries WHERE tenant_id = $1 AND lead_link_reason IN ('thread','same_email'))::text AS existing,
              (SELECT COALESCE(sum(l.cost_usd), 0) FROM llm_calls l JOIN workflow_runs r ON r.id = l.run_id AND r.system_key = $2 WHERE l.tenant_id = $1)::text AS cost`,
      [tenantId, S3_SYSTEM_KEY],
    ),
  ]);
  const total = Number(ratio[0]!.total);
  return {
    s3_inquiries_total: inquiries.map((row) => ({ status: row.status, channel: row.channel, count: Number(row.count) })),
    s3_leads_total: Object.fromEntries(leads.map((row) => [row.status, Number(row.count)])),
    s3_ack_with_facts_ratio: total === 0 ? null : Number((Number(ratio[0]!.facts) / total).toFixed(3)),
    s3_review_open: Number(review[0]!.open),
    s3_review_oldest_hours: review[0]!.oldest === null ? null : Number(Number(review[0]!.oldest).toFixed(1)),
    s3_leads_uncontacted: Number(uncontacted[0]!.count),
    s3_inquiries_attached_existing: Number(ratio[0]!.existing),
    s3_llm_cost_usd: Number(ratio[0]!.cost),
  };
}

export type S3RetentionResult = { inquiriesCleared: number; extractionsCleared: number };

/**
 * Schema §13: after `inquiry_retention_days` the email text and the
 * as-written values are emptied, and so are the model's raw and validated
 * output. Inquiries, checks, replies, leads, the timeline and the listing
 * snapshot (unit data, not prospect data) stay. Dry run unless `apply`.
 */
export async function applyS3Retention(db: Db, input: { apply: boolean; now?: Date }): Promise<S3RetentionResult> {
  const now = input.now ?? new Date();
  const result: S3RetentionResult = { inquiriesCleared: 0, extractionsCleared: 0 };
  const tenants = await db.query<{ tenant_id: string; config: unknown }>('SELECT tenant_id, config FROM tenant_systems WHERE system_key = $1', [S3_SYSTEM_KEY]);
  for (const tenant of tenants) {
    let days: number;
    try {
      days = parseS3Config(tenant.config).inquiryRetentionDays;
    } catch {
      continue; // an invalid config is its own critical alert; nothing is deleted on a guess
    }
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    const holding = `(subject IS NOT NULL OR body_text IS NOT NULL OR contact_name_as_written IS NOT NULL OR contact_phone_as_written IS NOT NULL
       OR contact_email_as_written IS NOT NULL OR move_in_as_written IS NOT NULL OR viewing_preference_as_written IS NOT NULL)`;
    const inquiries = await db.query<{ count: string }>(`SELECT count(*)::text AS count FROM s3_inquiries WHERE tenant_id = $1 AND received_at < $2 AND ${holding}`, [tenant.tenant_id, cutoff]);
    const extractions = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM s3_extractions e JOIN s3_inquiries i ON i.id = e.inquiry_id
        WHERE e.tenant_id = $1 AND i.received_at < $2 AND (e.raw_output IS NOT NULL OR e.validated_output IS NOT NULL)`,
      [tenant.tenant_id, cutoff],
    );
    result.inquiriesCleared += Number(inquiries[0]!.count);
    result.extractionsCleared += Number(extractions[0]!.count);
    if (!input.apply) continue;
    await db.query(
      `UPDATE s3_inquiries SET subject = NULL, body_text = NULL, contact_name_as_written = NULL, contact_phone_as_written = NULL,
              contact_email_as_written = NULL, move_in_as_written = NULL, viewing_preference_as_written = NULL, updated_at = now()
        WHERE tenant_id = $1 AND received_at < $2 AND ${holding}`,
      [tenant.tenant_id, cutoff],
    );
    await db.query(
      `UPDATE s3_extractions e SET raw_output = NULL, validated_output = NULL
         FROM s3_inquiries i WHERE i.id = e.inquiry_id AND e.tenant_id = $1 AND i.received_at < $2`,
      [tenant.tenant_id, cutoff],
    );
    // S3's own events carry the same text in their payload; the platform only empties raw_payload.
    await db.query(
      `UPDATE events SET payload = payload - 'subject' - 'text'
        WHERE tenant_id = $1 AND type = $2 AND occurred_at < $3 AND (payload ? 'subject' OR payload ? 'text')`,
      [tenant.tenant_id, 'leasing.inquiry.received', cutoff],
    );
  }
  return result;
}

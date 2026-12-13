import type { MailSender } from '../adapters/email/smtp-sender.ts';
import type { Db } from '../state/db.ts';
import { checkAlerts, kpi, type AlertOptions, type Kpi } from './metrics.ts';

/**
 * T-E3: the weekly numbers behind context/prd.md §8, for the operator. Numbers
 * only, no narrative: what a person makes of them is a separate step.
 */
export type WeeklyNumbers = {
  tenantId: string;
  from: Date;
  to: Date;
  kpi: Kpi;
  firstReplyWithin120s: { within: number; total: number };
  workOrdersCreated: number;
  llm: { calls: number; failed: number; costUsd: number };
  dlq: { createdInWindow: number; unresolvedNow: number };
  criticalAlertsNow: string[];
};

export async function weeklyNumbers(
  db: Db,
  input: { tenantId: string; to: Date; days?: number; alerts?: AlertOptions },
): Promise<WeeklyNumbers> {
  const to = input.to;
  const from = new Date(to.getTime() - (input.days ?? 7) * 86_400_000);
  const params = [input.tenantId, from, to];

  const [summary, firstReply, workOrders, llm, dlq, alerts] = await Promise.all([
    kpi(db, { tenantId: input.tenantId, from, to }),
    db.query<{ within: string; total: string }>(
      `SELECT count(*) FILTER (WHERE first_response_at - opened_at <= interval '120 seconds')::text AS within,
              count(*)::text AS total
         FROM s1_requests
        WHERE tenant_id = $1 AND opened_at >= $2 AND opened_at < $3 AND first_response_at IS NOT NULL`,
      params,
    ),
    db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM s1_work_orders WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3`,
      params,
    ),
    db.query<{ calls: string; failed: string; cost: string }>(
      `SELECT count(*)::text AS calls, count(*) FILTER (WHERE status <> 'ok')::text AS failed,
              COALESCE(sum(cost_usd), 0)::text AS cost
         FROM llm_calls WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3`,
      params,
    ),
    db.query<{ created: string; unresolved: string }>(
      `SELECT count(*) FILTER (WHERE created_at >= $2 AND created_at < $3)::text AS created,
              count(*) FILTER (WHERE resolved_at IS NULL)::text AS unresolved
         FROM dlq_items WHERE tenant_id = $1`,
      params,
    ),
    checkAlerts(db, to, input.alerts ?? {}),
  ]);

  return {
    tenantId: input.tenantId,
    from,
    to,
    kpi: summary,
    firstReplyWithin120s: { within: Number(firstReply[0]!.within), total: Number(firstReply[0]!.total) },
    workOrdersCreated: Number(workOrders[0]!.count),
    llm: { calls: Number(llm[0]!.calls), failed: Number(llm[0]!.failed), costUsd: Number(Number(llm[0]!.cost).toFixed(4)) },
    dlq: { createdInWindow: Number(dlq[0]!.created), unresolvedNow: Number(dlq[0]!.unresolved) },
    criticalAlertsNow: alerts.filter((alert) => alert.severity === 'critical').map((alert) => alert.code),
  };
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const day = (date: Date): string => date.toISOString().slice(0, 10);

export function renderWeeklyReport(n: WeeklyNumbers, deployment: string): { subject: string; text: string } {
  const reply = n.firstReplyWithin120s;
  const rows: [string, string, string][] = [
    ['Requests received', String(n.kpi.received), ''],
    ['1. Silent failures: DLQ items this week', String(n.dlq.createdInWindow), 'target 0'],
    ['   DLQ items unresolved now', String(n.dlq.unresolvedNow), 'target 0'],
    ['   Critical alerts now', n.criticalAlertsNow.length === 0 ? 'none' : n.criticalAlertsNow.join(', '), 'target none'],
    ['2. Handled without a person', n.kpi.received === 0 ? 'n/a' : pct(n.kpi.autoTriageRatio), 'target >= 75%'],
    ['   Waiting for the reporter (needs_info)', n.kpi.received === 0 ? 'n/a' : pct(n.kpi.needsInfoRatio), ''],
    ['   Decisions open now (HITL)', String(n.kpi.hitlOpen), ''],
    ['   Human touches per request', String(n.kpi.touchesPerRequest), ''],
    ['3. Duplicates merged by a coordinator', String(n.kpi.duplicatesPrevented), ''],
    ['   Duplicate candidates flagged', String(n.kpi.duplicateCandidates), ''],
    ['   Work orders created', String(n.workOrdersCreated), 'one per request at most (database constraint)'],
    ['4. Monitoring time', 'not measured by the system', 'log it by hand; target <= 4 h/week'],
    ['5. LLM cost (USD)', n.llm.costUsd.toFixed(4), `${n.llm.calls} calls, ${n.llm.failed} failed; target <= 10% of retainer`],
    ['6. Explainability', 'not measured by the system', 'learning review'],
    ['First reply within 120 s (AC-5)', reply.total === 0 ? 'n/a' : `${reply.within}/${reply.total} (${pct(reply.within / reply.total)})`, 'target >= 95%'],
    ['First reply p95 (s)', n.kpi.firstResponseP95Seconds === null ? 'n/a' : n.kpi.firstResponseP95Seconds.toFixed(0), 'target <= 120'],
    ['Resolution median (h)', n.kpi.resolutionMedianHours === null ? 'n/a' : n.kpi.resolutionMedianHours.toFixed(1), ''],
  ];
  const width = Math.max(...rows.map((row) => row[0].length));
  const valueWidth = Math.max(...rows.map((row) => row[1].length));
  const lines = [
    `Weekly report for ${n.tenantId} on ${deployment}`,
    `Window: ${n.from.toISOString()} to ${n.to.toISOString()} (UTC)`,
    '',
    ...rows.map(([label, value, note]) => `${label.padEnd(width)}  ${value.padStart(valueWidth)}  ${note}`.trimEnd()),
    '',
    'Numbers only. Targets are the hypotheses in context/prd.md section 8.',
  ];
  return {
    subject: `[${deployment}] weekly report ${n.tenantId} ${day(n.from)} to ${day(n.to)}`,
    text: lines.join('\n'),
  };
}

export async function sendWeeklyReport(
  mail: MailSender,
  report: { subject: string; text: string },
  recipients: string[],
  deployment: string,
  now: Date,
): Promise<void> {
  if (recipients.length === 0) throw new Error('OPS_ALERT_EMAILS is empty: the report has nowhere to go');
  for (const to of recipients) {
    await mail.send({
      to,
      subject: report.subject,
      text: report.text,
      messageId: `<weekly-${now.getTime()}-${encodeURIComponent(to)}@${deployment}>`,
    });
  }
}

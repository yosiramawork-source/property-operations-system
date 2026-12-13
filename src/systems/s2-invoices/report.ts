import { unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../../platform/state/db.ts';
import { parseS2Config } from './domain/config.ts';
import { exponentOf, formatMinor } from '../../shared/money.ts';
import { S2_SYSTEM_KEY } from './system-key.ts';

/** S2's numbers for a window (PRD §7). Numbers only; reading them is a separate step. */
export type S2WeeklyNumbers = {
  received: number;
  matchedBySystem: number;
  matchedByPerson: number;
  reviewOpenNow: number;
  reviewReasons: Record<string, number>;
  duplicatesBlocked: number;
  duplicateValue: Record<string, number>;
  rejected: number;
  exported: number;
  processingP95Seconds: number | null;
  reviewMedianHours: number | null;
  llmCostPerInvoiceUsd: number | null;
};

export async function s2WeeklyNumbers(db: Db, input: { tenantId: string; from: Date; to: Date }): Promise<S2WeeklyNumbers> {
  const params = [input.tenantId, input.from, input.to];
  const [counts, reasons, dupValue, timing, review, cost, open] = await Promise.all([
    db.query<{ received: string; by_system: string; by_person: string; duplicates: string; rejected: string; exported: string }>(
      `SELECT count(*)::text AS received,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM s2_invoice_matches m WHERE m.invoice_id = i.id AND m.matched_by = 'system'))::text AS by_system,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM s2_invoice_matches m WHERE m.invoice_id = i.id AND m.matched_by = 'human'))::text AS by_person,
              count(*) FILTER (WHERE status = 'duplicate')::text AS duplicates,
              count(*) FILTER (WHERE status = 'rejected')::text AS rejected,
              count(*) FILTER (WHERE status = 'exported')::text AS exported
         FROM s2_invoices i WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3`,
      params,
    ),
    db.query<{ reason: string; count: string }>(
      `SELECT review_reason AS reason, count(DISTINCT invoice_id)::text AS count
         FROM s2_invoice_checks WHERE tenant_id = $1 AND round = 1 AND result = 'fail' AND created_at >= $2 AND created_at < $3
        GROUP BY review_reason ORDER BY count(DISTINCT invoice_id) DESC`,
      params,
    ),
    db.query<{ currency: string; total: string }>(
      `SELECT currency, COALESCE(sum(total_minor), 0)::text AS total FROM s2_invoices
        WHERE tenant_id = $1 AND status = 'duplicate' AND currency IS NOT NULL AND created_at >= $2 AND created_at < $3
        GROUP BY currency`,
      params,
    ),
    db.query<{ p95: string | null }>(
      `SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (c.first_check - e.received_at)))::text AS p95
         FROM s2_invoices i
         JOIN events e ON e.id = i.event_id
         JOIN LATERAL (SELECT min(created_at) AS first_check FROM s2_invoice_events v
                        WHERE v.invoice_id = i.id AND v.event_type = 'checked') c ON c.first_check IS NOT NULL
        WHERE i.tenant_id = $1 AND i.created_at >= $2 AND i.created_at < $3`,
      params,
    ),
    db.query<{ median: string | null }>(
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (h.decided_at - h.created_at)) / 3600)::text AS median
         FROM hitl_tasks h JOIN workflow_runs r ON r.id = h.run_id AND r.system_key = $4
        WHERE h.tenant_id = $1 AND h.decision IS NOT NULL AND h.decided_at >= $2 AND h.decided_at < $3`,
      [...params, S2_SYSTEM_KEY],
    ),
    db.query<{ cost: string; invoices: string }>(
      `SELECT COALESCE(sum(l.cost_usd), 0)::text AS cost, count(DISTINCT l.run_id)::text AS invoices
         FROM llm_calls l JOIN workflow_runs r ON r.id = l.run_id AND r.system_key = $4
        WHERE l.tenant_id = $1 AND l.created_at >= $2 AND l.created_at < $3`,
      [...params, S2_SYSTEM_KEY],
    ),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM s2_invoices WHERE tenant_id = $1 AND status = 'needs_review'`, [input.tenantId]),
  ]);
  const c = counts[0]!;
  const invoicesWithCost = Number(cost[0]!.invoices);
  return {
    received: Number(c.received),
    matchedBySystem: Number(c.by_system),
    matchedByPerson: Number(c.by_person),
    reviewOpenNow: Number(open[0]!.count),
    reviewReasons: Object.fromEntries(reasons.map((r) => [r.reason, Number(r.count)])),
    duplicatesBlocked: Number(c.duplicates),
    duplicateValue: Object.fromEntries(dupValue.map((d) => [d.currency.trim(), Number(d.total)])),
    rejected: Number(c.rejected),
    exported: Number(c.exported),
    processingP95Seconds: timing[0]?.p95 === null || timing[0]?.p95 === undefined ? null : Number(timing[0].p95),
    reviewMedianHours: review[0]?.median === null || review[0]?.median === undefined ? null : Number(review[0].median),
    llmCostPerInvoiceUsd: invoicesWithCost === 0 ? null : Number((Number(cost[0]!.cost) / invoicesWithCost).toFixed(6)),
  };
}

export function renderS2Weekly(n: S2WeeklyNumbers): string {
  const pct = (part: number): string => (n.received === 0 ? 'n/a' : `${((part / n.received) * 100).toFixed(1)}%`);
  const money = (values: Record<string, number>): string =>
    Object.keys(values).length === 0 ? '0' : Object.entries(values).map(([currency, minor]) => `${currency} ${formatMinor(minor, exponentOf(currency))}`).join(', ');
  const rows: [string, string, string][] = [
    ['Invoices received', String(n.received), ''],
    ['Matched without a person', `${n.matchedBySystem} (${pct(n.matchedBySystem)})`, ''],
    ['Matched by a person', String(n.matchedByPerson), 'failed checks overridden are recorded'],
    ['Waiting for review now', String(n.reviewOpenNow), ''],
    ['Duplicates blocked', `${n.duplicatesBlocked} (${money(n.duplicateValue)})`, 'never payable twice (database constraint)'],
    ['Rejected', String(n.rejected), ''],
    ['Exported for payment', String(n.exported), ''],
    ['Received to checked, p95 (s)', n.processingP95Seconds === null ? 'n/a' : n.processingP95Seconds.toFixed(0), 'target <= 300 (AC-12)'],
    ['Review, median wait (h)', n.reviewMedianHours === null ? 'n/a' : n.reviewMedianHours.toFixed(1), ''],
    ['LLM cost per invoice (USD)', n.llmCostPerInvoiceUsd === null ? 'n/a' : n.llmCostPerInvoiceUsd.toFixed(4), ''],
  ];
  const width = Math.max(...rows.map((row) => row[0].length));
  const reasons = Object.entries(n.reviewReasons).map(([reason, count]) => `${reason} ${count}`).join(', ') || 'none';
  return [
    'S2 invoices',
    ...rows.map(([label, value, note]) => `${label.padEnd(width)}  ${value}  ${note}`.trimEnd()),
    `Why invoices waited (first check): ${reasons}`,
  ].join('\n');
}

export type S2RetentionResult = { documentsCleared: number; filesDeleted: number };

/**
 * Schema §13: after `document_retention_days` the PDF file and the text read
 * from it are removed; the invoice, its checks, its match and its timeline stay.
 * Dry run unless `apply`.
 */
export async function applyS2Retention(
  db: Db,
  input: { apply: boolean; attachmentDir: string; now?: Date },
): Promise<S2RetentionResult> {
  const now = input.now ?? new Date();
  const result: S2RetentionResult = { documentsCleared: 0, filesDeleted: 0 };
  const tenants = await db.query<{ tenant_id: string; config: unknown }>(
    `SELECT tenant_id, config FROM tenant_systems WHERE system_key = $1`,
    [S2_SYSTEM_KEY],
  );
  const root = path.resolve(input.attachmentDir);
  for (const tenant of tenants) {
    const days = parseS2Config(tenant.config).documentRetentionDays;
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    const documents = await db.query<{ id: string; storage_ref: string | null }>(
      `SELECT d.id, d.storage_ref FROM s2_invoice_documents d JOIN s2_invoices i ON i.id = d.invoice_id
        WHERE d.tenant_id = $1 AND i.created_at < $2 AND (d.storage_ref IS NOT NULL OR d.extracted_text IS NOT NULL)`,
      [tenant.tenant_id, cutoff],
    );
    result.documentsCleared += documents.length;
    if (!input.apply) continue;
    for (const document of documents) {
      if (document.storage_ref) {
        const target = path.resolve(document.storage_ref);
        // Never follow a reference outside the storage root, whatever the row says.
        if (target.startsWith(root)) {
          try {
            await unlink(target);
            result.filesDeleted += 1;
          } catch {
            // Already gone is a success for retention purposes.
          }
        }
      }
      await db.query('UPDATE s2_invoice_documents SET storage_ref = NULL, extracted_text = NULL WHERE tenant_id = $1 AND id = $2', [
        tenant.tenant_id,
        document.id,
      ]);
    }
  }
  return result;
}

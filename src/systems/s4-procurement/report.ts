import { unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '../../platform/state/db.ts';
import { formatMoney } from './domain/templates.ts';
import { parseS4Config } from './domain/config.ts';
import { S4_MESSAGE_EVENT, S4_SYSTEM_KEY } from './system-key.ts';

/**
 * S4's numbers for a window (PRD §8, design §12). Numbers only; reading them
 * is a separate step. In the laptop phase the vendors are the owner's
 * simulator and the prices are made up, so the report says SIMULATION and
 * never reports "savings" (PRD §8).
 */
export type S4WeeklyNumbers = {
  rfqs: { sent: number; completed: number; cancelled: number };
  invitationsSent: number;
  vendorsAnswered: number;
  answeredAfterReminder: number;
  firstQuoteMedianHours: number | null;
  secondQuoteMedianHours: number | null;
  cycleMedianHours: number | null;
  quotesRecorded: number;
  quotesRecordedAutomatically: number;
  reviewReasons: Record<string, number>;
  reviewWaitMedianHours: number | null;
  approvalWaitMedianHours: number | null;
  notCheapestChoices: number;
  notCheapestReasons: string[];
  posByOutcome: { accepted: number; refused: number; cancelled: number; unansweredNow: number };
  acceptedValue: Record<string, number>;
  mismatchesHandled: number;
  llmCostPerReplyUsd: number | null;
};

const median = (column: string): string => `(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${column}))::text`;
const hours = (value: string | null | undefined): number | null => (value === null || value === undefined ? null : Number(Number(value).toFixed(1)));

export async function s4WeeklyNumbers(db: Db, input: { tenantId: string; from: Date; to: Date }): Promise<S4WeeklyNumbers> {
  const params = [input.tenantId, input.from, input.to];
  const [rfqs, invitations, quoteTimes, cycle, recorded, reasons, reviewWait, approvalWait, notCheapest, outcomes, value, mismatch, cost] = await Promise.all([
    db.query<{ sent: string; completed: string; cancelled: string }>(
      `SELECT count(*) FILTER (WHERE opened_at >= $2 AND opened_at < $3)::text AS sent,
              count(*) FILTER (WHERE completed_at >= $2 AND completed_at < $3)::text AS completed,
              count(*) FILTER (WHERE cancelled_at >= $2 AND cancelled_at < $3)::text AS cancelled
         FROM s4_rfqs WHERE tenant_id = $1`,
      params,
    ),
    // Invitations sent in the window, whether the vendor wrote back at all, and whether only after the reminder.
    db.query<{ sent: string; answered: string; after_reminder: string }>(
      `SELECT count(*)::text AS sent,
              count(*) FILTER (WHERE v.first_reply_at IS NOT NULL)::text AS answered,
              count(*) FILTER (WHERE v.first_reply_at > n.sent_at)::text AS after_reminder
         FROM s4_rfq_vendors v
         LEFT JOIN s4_notifications n ON n.rfq_vendor_id = v.id AND n.template_key = 'rfq_reminder' AND n.status IN ('sent','delivered')
        WHERE v.tenant_id = $1 AND v.sent_at >= $2 AND v.sent_at < $3`,
      params,
    ),
    // For requests sent in the window: hours from sending to the first and to the second vendor's first quote.
    db.query<{ first: string | null; second: string | null }>(
      `WITH firsts AS (
         SELECT r.id AS rfq_id, r.opened_at, min(m.received_at) AS quoted_at
           FROM s4_rfqs r JOIN s4_rfq_vendors v ON v.rfq_id = r.id
           JOIN s4_quotes q ON q.rfq_vendor_id = v.id JOIN s4_messages m ON m.id = q.message_id
          WHERE r.tenant_id = $1 AND r.opened_at >= $2 AND r.opened_at < $3
          GROUP BY r.id, r.opened_at, v.id),
       ranked AS (SELECT rfq_id, EXTRACT(EPOCH FROM (quoted_at - opened_at)) / 3600 AS h, row_number() OVER (PARTITION BY rfq_id ORDER BY quoted_at) AS n FROM firsts)
       SELECT (SELECT ${median('h')} FROM ranked WHERE n = 1) AS first, (SELECT ${median('h')} FROM ranked WHERE n = 2) AS second`,
      params,
    ),
    db.query<{ median: string | null }>(
      `SELECT ${median('EXTRACT(EPOCH FROM (p.answered_at - r.opened_at)) / 3600')} AS median
         FROM s4_purchase_orders p JOIN s4_rfqs r ON r.id = p.rfq_id
        WHERE p.tenant_id = $1 AND p.status = 'accepted' AND p.answered_at >= $2 AND p.answered_at < $3`,
      params,
    ),
    db.query<{ total: string; automatic: string }>(
      `SELECT count(*)::text AS total, count(*) FILTER (WHERE recorded_by IS NULL)::text AS automatic
         FROM s4_quotes WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3`,
      params,
    ),
    // Why the quotes a person recorded went to the queue first.
    db.query<{ reason: string; count: string }>(
      `SELECT reason, count(*)::text AS count FROM s4_quotes q JOIN s4_messages m ON m.id = q.message_id, unnest(m.review_reasons) AS reason
        WHERE q.tenant_id = $1 AND q.recorded_by IS NOT NULL AND q.created_at >= $2 AND q.created_at < $3 GROUP BY reason ORDER BY 2 DESC`,
      params,
    ),
    db.query<{ median: string | null }>(
      `SELECT ${median('EXTRACT(EPOCH FROM (h.decided_at - h.created_at)) / 3600')} AS median
         FROM hitl_tasks h JOIN workflow_runs r ON r.id = h.run_id AND r.system_key = $4
        WHERE h.tenant_id = $1 AND h.decided_at >= $2 AND h.decided_at < $3`,
      [...params, S4_SYSTEM_KEY],
    ),
    db.query<{ median: string | null }>(
      `SELECT ${median('EXTRACT(EPOCH FROM (approved_at - selected_at)) / 3600')} AS median FROM s4_purchase_orders WHERE tenant_id = $1 AND approved_at >= $2 AND approved_at < $3`,
      params,
    ),
    db.query<{ reason: string | null }>(
      `SELECT selection_reason AS reason FROM s4_purchase_orders
        WHERE tenant_id = $1 AND selected_at >= $2 AND selected_at < $3 AND selection_facts->'reasons_required' ? 'not_clearly_cheapest' ORDER BY selected_at`,
      params,
    ),
    db.query<{ accepted: string; refused: string; cancelled: string; unanswered: string }>(
      `SELECT count(*) FILTER (WHERE status = 'accepted' AND answered_at >= $2 AND answered_at < $3)::text AS accepted,
              count(*) FILTER (WHERE status = 'refused' AND answered_at >= $2 AND answered_at < $3)::text AS refused,
              count(*) FILTER (WHERE status = 'cancelled' AND cancelled_at >= $2 AND cancelled_at < $3)::text AS cancelled,
              count(*) FILTER (WHERE status = 'sent')::text AS unanswered
         FROM s4_purchase_orders WHERE tenant_id = $1`,
      params,
    ),
    db.query<{ currency: string; total: string }>(
      `SELECT currency, sum(amount_minor)::text AS total FROM s4_purchase_orders
        WHERE tenant_id = $1 AND status = 'accepted' AND answered_at >= $2 AND answered_at < $3 GROUP BY currency`,
      params,
    ),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM s4_events WHERE tenant_id = $1 AND event_type = 'mismatch_handled' AND created_at >= $2 AND created_at < $3`, params),
    db.query<{ cost: string; replies: string }>(
      `SELECT (SELECT COALESCE(sum(l.cost_usd), 0) FROM llm_calls l JOIN workflow_runs r ON r.id = l.run_id AND r.system_key = $4
                WHERE l.tenant_id = $1 AND l.created_at >= $2 AND l.created_at < $3)::text AS cost,
              (SELECT count(*) FROM s4_messages WHERE tenant_id = $1 AND received_at >= $2 AND received_at < $3)::text AS replies`,
      [...params, S4_SYSTEM_KEY],
    ),
  ]);
  const replies = Number(cost[0]!.replies);
  return {
    rfqs: { sent: Number(rfqs[0]!.sent), completed: Number(rfqs[0]!.completed), cancelled: Number(rfqs[0]!.cancelled) },
    invitationsSent: Number(invitations[0]!.sent),
    vendorsAnswered: Number(invitations[0]!.answered),
    answeredAfterReminder: Number(invitations[0]!.after_reminder),
    firstQuoteMedianHours: hours(quoteTimes[0]?.first),
    secondQuoteMedianHours: hours(quoteTimes[0]?.second),
    cycleMedianHours: hours(cycle[0]?.median),
    quotesRecorded: Number(recorded[0]!.total),
    quotesRecordedAutomatically: Number(recorded[0]!.automatic),
    reviewReasons: Object.fromEntries(reasons.map((r) => [r.reason, Number(r.count)])),
    reviewWaitMedianHours: hours(reviewWait[0]?.median),
    approvalWaitMedianHours: hours(approvalWait[0]?.median),
    notCheapestChoices: notCheapest.length,
    notCheapestReasons: notCheapest.map((r) => (r.reason ?? '').replace(/\s+/g, ' ').slice(0, 100)),
    posByOutcome: { accepted: Number(outcomes[0]!.accepted), refused: Number(outcomes[0]!.refused), cancelled: Number(outcomes[0]!.cancelled), unansweredNow: Number(outcomes[0]!.unanswered) },
    acceptedValue: Object.fromEntries(value.map((v) => [v.currency, Number(v.total)])),
    mismatchesHandled: Number(mismatch[0]!.count),
    llmCostPerReplyUsd: replies === 0 ? null : Number((Number(cost[0]!.cost) / replies).toFixed(6)),
  };
}

export function renderS4Weekly(n: S4WeeklyNumbers): string {
  const pct = (part: number, whole: number): string => (whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(1)}%`);
  const h = (value: number | null): string => (value === null ? 'n/a' : value.toFixed(1));
  const list = (values: Record<string, number>): string => Object.entries(values).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  const rows: [string, string, string][] = [
    ['Requests sent / completed / cancelled', `${n.rfqs.sent} / ${n.rfqs.completed} / ${n.rfqs.cancelled}`, ''],
    ['Vendors who answered', `${n.vendorsAnswered} of ${n.invitationsSent} (${pct(n.vendorsAnswered, n.invitationsSent)})`, `${n.answeredAfterReminder} only after the reminder`],
    ['First quote, median (h)', h(n.firstQuoteMedianHours), 'from the request being sent'],
    ['Second quote, median (h)', h(n.secondQuoteMedianHours), ''],
    ['Request to accepted PO, median (h)', h(n.cycleMedianHours), ''],
    ['Quotes recorded without a person', `${n.quotesRecordedAutomatically} of ${n.quotesRecorded} (${pct(n.quotesRecordedAutomatically, n.quotesRecorded)})`, `queue reasons: ${list(n.reviewReasons)}`],
    ['Queue wait, median (h)', h(n.reviewWaitMedianHours), ''],
    ['Chosen to approved, median (h)', h(n.approvalWaitMedianHours), ''],
    ['Not the clearly cheapest', String(n.notCheapestChoices), ''],
    ['POs accepted / refused / cancelled', `${n.posByOutcome.accepted} / ${n.posByOutcome.refused} / ${n.posByOutcome.cancelled}`, `${n.posByOutcome.unansweredNow} sent and not answered now`],
    ['Accepted PO value', Object.entries(n.acceptedValue).map(([currency, minor]) => formatMoney(minor, currency)).join(', ') || 'none', ''],
    ['S1/S4 vendor differences handled', String(n.mismatchesHandled), ''],
    ['LLM cost per vendor reply (USD)', n.llmCostPerReplyUsd === null ? 'n/a' : n.llmCostPerReplyUsd.toFixed(4), ''],
  ];
  const width = Math.max(...rows.map((row) => row[0].length));
  return [
    'S4 procurement (SIMULATION: vendors are the owner\'s simulator and the prices are made up; no savings are reported)',
    ...rows.map(([label, value, note]) => `${label.padEnd(width)}  ${value}  ${note}`.trimEnd()),
    ...(n.notCheapestReasons.length > 0 ? [`Reasons for not choosing the clearly cheapest: ${n.notCheapestReasons.map((r) => `"${r}"`).join('; ')}`] : []),
  ].join('\n');
}

/** The metrics of design §12, now, for /internal/procurement/metrics. */
export async function s4Metrics(db: Db, tenantId: string, now: Date = new Date()): Promise<Record<string, unknown>> {
  const [rfqs, pos, invitations, second, recorded, review, processing, reminders, cost] = await Promise.all([
    db.query<{ status: string; count: string }>(`SELECT status, count(*)::text AS count FROM s4_rfqs WHERE tenant_id = $1 GROUP BY 1`, [tenantId]),
    db.query<{ status: string; count: string }>(`SELECT status, count(*)::text AS count FROM s4_purchase_orders WHERE tenant_id = $1 GROUP BY 1`, [tenantId]),
    db.query<{ sent: string; answered: string }>(
      `SELECT count(*)::text AS sent, count(*) FILTER (WHERE first_reply_at IS NOT NULL)::text AS answered FROM s4_rfq_vendors WHERE tenant_id = $1 AND sent_at IS NOT NULL`,
      [tenantId],
    ),
    db.query<{ median: string | null }>(
      `WITH firsts AS (
         SELECT r.id AS rfq_id, r.opened_at, min(m.received_at) AS quoted_at
           FROM s4_rfqs r JOIN s4_rfq_vendors v ON v.rfq_id = r.id JOIN s4_quotes q ON q.rfq_vendor_id = v.id JOIN s4_messages m ON m.id = q.message_id
          WHERE r.tenant_id = $1 GROUP BY r.id, r.opened_at, v.id),
       ranked AS (SELECT EXTRACT(EPOCH FROM (quoted_at - opened_at)) / 3600 AS h, row_number() OVER (PARTITION BY rfq_id ORDER BY quoted_at) AS n FROM firsts)
       SELECT ${median('h')} AS median FROM ranked WHERE n = 2`,
      [tenantId],
    ),
    db.query<{ total: string; automatic: string }>(`SELECT count(*)::text AS total, count(*) FILTER (WHERE recorded_by IS NULL)::text AS automatic FROM s4_quotes WHERE tenant_id = $1`, [tenantId]),
    db.query<{ open: string; oldest: string | null }>(
      `SELECT count(*)::text AS open, (EXTRACT(EPOCH FROM ($2::timestamptz - min(h.created_at))) / 3600)::text AS oldest
         FROM hitl_tasks h JOIN workflow_runs r ON r.id = h.run_id AND r.system_key = $3
        WHERE h.tenant_id = $1 AND h.decision IS NULL AND h.decided_at IS NULL`,
      [tenantId, now, S4_SYSTEM_KEY],
    ),
    db.query<{ p50: string | null; p95: string | null }>(
      `SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (processed_at - created_at))))::text AS p50,
              (percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (processed_at - created_at))))::text AS p95
         FROM s4_messages WHERE tenant_id = $1 AND processed_at IS NOT NULL`,
      [tenantId],
    ),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM s4_notifications WHERE tenant_id = $1 AND template_key = 'rfq_reminder' AND status IN ('sent','delivered')`, [tenantId]),
    db.query<{ cost: string }>(
      `SELECT COALESCE(sum(l.cost_usd), 0)::text AS cost FROM llm_calls l JOIN workflow_runs r ON r.id = l.run_id AND r.system_key = $2 WHERE l.tenant_id = $1`,
      [tenantId, S4_SYSTEM_KEY],
    ),
  ]);
  const sent = Number(invitations[0]!.sent);
  const total = Number(recorded[0]!.total);
  const seconds = (value: string | null | undefined): number | null => (value === null || value === undefined ? null : Number(Number(value).toFixed(1)));
  return {
    s4_rfqs_total: Object.fromEntries(rfqs.map((row) => [row.status, Number(row.count)])),
    s4_vendor_response_ratio: sent === 0 ? null : Number((Number(invitations[0]!.answered) / sent).toFixed(3)),
    s4_time_to_second_quote_hours: hours(second[0]?.median),
    s4_quotes_auto_recorded_ratio: total === 0 ? null : Number((Number(recorded[0]!.automatic) / total).toFixed(3)),
    s4_review_open: Number(review[0]!.open),
    s4_review_oldest_hours: hours(review[0]!.oldest),
    s4_pos_total: Object.fromEntries(pos.map((row) => [row.status, Number(row.count)])),
    s4_reply_processing_seconds: { p50: seconds(processing[0]?.p50), p95: seconds(processing[0]?.p95) },
    s4_reminders_sent: Number(reminders[0]!.count),
    s4_llm_cost_usd: Number(cost[0]!.cost),
  };
}

export type S4RetentionResult = { messagesCleared: number; documentsCleared: number; filesDeleted: number; filesKeptShared: number; extractionsCleared: number };

/**
 * Schema §16: after `document_retention_days` the email text, the text read
 * from PDFs, the PDF files and the model's raw and validated output are
 * emptied. Not for a message that is still `received` or `needs_review`, nor
 * for one whose request is still `open`. Requests, invitations, quotes, POs,
 * checks, notifications and the timeline stay. Dry run unless `apply`.
 *
 * Stored files are named by their checksum (platform storage), so the same
 * PDF in one email is one file shared by S1, S2 and S4. A file is deleted
 * only when no other row, in any system, still points to it.
 */
export async function applyS4Retention(db: Db, input: { apply: boolean; attachmentDir: string; now?: Date }): Promise<S4RetentionResult> {
  const now = input.now ?? new Date();
  const result: S4RetentionResult = { messagesCleared: 0, documentsCleared: 0, filesDeleted: 0, filesKeptShared: 0, extractionsCleared: 0 };
  const tenants = await db.query<{ tenant_id: string; config: unknown }>('SELECT tenant_id, config FROM tenant_systems WHERE system_key = $1', [S4_SYSTEM_KEY]);
  const root = path.resolve(input.attachmentDir);
  for (const tenant of tenants) {
    let days: number;
    try {
      days = parseS4Config(tenant.config).documentRetentionDays;
    } catch {
      continue; // an invalid config is its own critical alert; nothing is deleted on a guess
    }
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    const due = await db.query<{ id: string; holds_text: boolean }>(
      `SELECT m.id, (m.subject IS NOT NULL OR m.body_text IS NOT NULL) AS holds_text FROM s4_messages m
         LEFT JOIN s4_rfq_vendors v ON v.id = m.rfq_vendor_id LEFT JOIN s4_rfqs r ON r.id = v.rfq_id
        WHERE m.tenant_id = $1 AND m.received_at < $2 AND m.status NOT IN ('received','needs_review') AND (r.status IS NULL OR r.status <> 'open')`,
      [tenant.tenant_id, cutoff],
    );
    if (due.length === 0) continue;
    const ids = due.map((m) => m.id);
    const documents = await db.query<{ id: string; storage_path: string | null }>(
      'SELECT id, storage_path FROM s4_message_documents WHERE tenant_id = $1 AND message_id = ANY($2) AND (storage_path IS NOT NULL OR extracted_text IS NOT NULL)',
      [tenant.tenant_id, ids],
    );
    const extractions = await db.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM s4_extractions WHERE tenant_id = $1 AND message_id = ANY($2) AND (raw_output IS NOT NULL OR validated_output IS NOT NULL)',
      [tenant.tenant_id, ids],
    );
    result.messagesCleared += due.filter((m) => m.holds_text).length;
    result.documentsCleared += documents.length;
    result.extractionsCleared += Number(extractions[0]!.count);
    if (!input.apply) continue;

    await db.query('UPDATE s4_messages SET subject = NULL, body_text = NULL, updated_at = now() WHERE tenant_id = $1 AND id = ANY($2)', [tenant.tenant_id, ids]);
    await db.query('UPDATE s4_extractions SET raw_output = NULL, validated_output = NULL WHERE tenant_id = $1 AND message_id = ANY($2)', [tenant.tenant_id, ids]);
    // The event payload carries the same subject and text; the platform only empties raw_payload.
    await db.query(
      `UPDATE events SET payload = payload - 'subject' - 'text'
        WHERE tenant_id = $1 AND type = $2 AND id IN (SELECT event_id FROM s4_messages WHERE tenant_id = $1 AND id = ANY($3)) AND (payload ? 'subject' OR payload ? 'text')`,
      [tenant.tenant_id, S4_MESSAGE_EVENT, ids],
    );
    for (const document of documents) {
      await db.query('UPDATE s4_message_documents SET storage_path = NULL, extracted_text = NULL WHERE tenant_id = $1 AND id = $2', [tenant.tenant_id, document.id]);
      if (!document.storage_path) continue;
      const target = path.resolve(document.storage_path);
      // Never follow a reference outside the storage root, whatever the row says.
      if (!target.startsWith(root + path.sep)) continue;
      if (await stillUsed(db, path.basename(target), target)) {
        result.filesKeptShared += 1;
        continue;
      }
      try {
        await unlink(target);
        result.filesDeleted += 1;
      } catch {
        // Already gone is a success for retention purposes.
      }
    }
  }
  return result;
}

/** Whether any row in S1, S2 or S4 still points to this stored file. */
async function stillUsed(db: Db, basename: string, target: string): Promise<boolean> {
  const rows = await db.query<{ ref: string }>(
    `SELECT storage_path AS ref FROM s4_message_documents WHERE storage_path IS NOT NULL AND right(storage_path, length($1)) = $1
     UNION ALL SELECT storage_ref FROM s2_invoice_documents WHERE storage_ref IS NOT NULL AND right(storage_ref, length($1)) = $1
     UNION ALL SELECT storage_ref FROM s1_attachments WHERE right(storage_ref, length($1)) = $1`,
    [basename],
  );
  return rows.some((row) => path.resolve(row.ref) === target);
}

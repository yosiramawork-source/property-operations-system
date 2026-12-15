import type { Alert } from '../../platform/observability/metrics.ts';
import type { Db } from '../../platform/state/db.ts';
import { parseS4Config, s4ConfigProblems, type S4Config } from './domain/config.ts';
import { assignmentMismatch } from './domain/eligibility.ts';
import { contractProblems, readWorkOrder } from './state/contracts.ts';
import { S4_SYSTEM_KEY } from './system-key.ts';

const ACTIVE_PO = `('pending_approval','approved','sent','accepted')`;

/**
 * S4's ten alerts (design §12), added to the platform's by scripts/alerts.ts
 * (npm run alerts). Only tenants with S4 switched on are looked at. Every
 * threshold is read from the tenant's S4 config; `now` is passed in so a test
 * can move the clock.
 */
export async function checkS4Alerts(db: Db, now: Date): Promise<Alert[]> {
  const tenants = await db.query<{ tenant_id: string; config: unknown }>(
    `SELECT ts.tenant_id, ts.config FROM tenant_systems ts JOIN tenants t ON t.id = ts.tenant_id
      WHERE ts.system_key = $1 AND ts.status = 'active' AND t.status = 'active'`,
    [S4_SYSTEM_KEY],
  );
  if (tenants.length === 0) return [];
  const alerts: Alert[] = [];

  const contract = await contractProblems(db);
  if (contract.length > 0) {
    alerts.push({ code: 's4_contract_broken', severity: 'critical', detail: `${contract.join('; ')}. S4 cannot read S1 or S2: vendor replies go to the DLQ` });
  }

  for (const tenant of tenants) {
    const problems = s4ConfigProblems(tenant.config);
    if (problems.length > 0) {
      alerts.push({ code: 's4_config_invalid', severity: 'critical', detail: `${tenant.tenant_id}: ${problems.join('; ')}` });
      continue;
    }
    const config: S4Config = parseS4Config(tenant.config);
    const id = tenant.tenant_id;
    const count = async (sql: string, params: unknown[]): Promise<{ count: number; codes: string[] }> => {
      const rows = await db.query<{ code: string }>(sql, params);
      return { count: rows.length, codes: rows.slice(0, 5).map((r) => r.code) };
    };
    const named = (codes: string[], total: number): string => `${codes.join(', ')}${total > codes.length ? ` and ${total - codes.length} more` : ''}`;

    const notSent = await count(
      `SELECT reference_code AS code FROM s4_purchase_orders WHERE tenant_id = $1 AND status = 'approved' AND approved_at < $2::timestamptz - make_interval(mins => $3) ORDER BY approved_at`,
      [id, now, config.poUnsentAlertMinutes],
    );
    if (notSent.count > 0) {
      alerts.push({ code: 's4_po_not_sent', severity: 'critical', detail: `${id}: ${notSent.count} approved PO(s) not sent after ${config.poUnsentAlertMinutes} min (held, undeliverable or the worker is down): ${named(notSent.codes, notSent.count)}` });
    }

    const unanswered = await count(
      `SELECT reference_code AS code FROM s4_purchase_orders WHERE tenant_id = $1 AND status = 'sent' AND sent_at < $2::timestamptz - make_interval(hours => $3) ORDER BY sent_at`,
      [id, now, config.poAnswerAlertHours],
    );
    if (unanswered.count > 0) {
      alerts.push({ code: 's4_po_unanswered', severity: 'warn', detail: `${id}: ${unanswered.count} PO(s) sent more than ${config.poAnswerAlertHours}h ago without the vendor's answer recorded: ${named(unanswered.codes, unanswered.count)}` });
    }

    const awaiting = await count(
      `SELECT reference_code AS code FROM s4_purchase_orders WHERE tenant_id = $1 AND status = 'pending_approval' AND selected_at < $2::timestamptz - make_interval(hours => $3) ORDER BY selected_at`,
      [id, now, config.approvalAlertHours],
    );
    if (awaiting.count > 0) {
      alerts.push({ code: 's4_po_awaiting_approval', severity: 'warn', detail: `${id}: ${awaiting.count} PO(s) waiting for approval more than ${config.approvalAlertHours}h: ${named(awaiting.codes, awaiting.count)}` });
    }

    // Design §10.7, computed from S1 every time.
    const candidates = await db.query<{ id: string; reference_code: string; status: string; sent_at: Date | null; work_order_id: string; vendor_id: string; vendor_names_normalized: string[]; answered_at: Date | null; mismatch_handled_at: Date | null }>(
      `SELECT id, reference_code, status, sent_at, work_order_id, vendor_id, vendor_names_normalized, answered_at, mismatch_handled_at
         FROM s4_purchase_orders WHERE tenant_id = $1 AND mismatch_handled_at IS NULL AND (status = 'accepted' OR (status = 'cancelled' AND sent_at IS NOT NULL))`,
      [id],
    );
    const mismatched: string[] = [];
    for (const po of candidates) {
      const replaced = await db.query(`SELECT 1 FROM s4_purchase_orders WHERE tenant_id = $1 AND work_order_id = $2 AND vendor_id = $3 AND id <> $4 AND status IN ${ACTIVE_PO}`, [
        id,
        po.work_order_id,
        po.vendor_id,
        po.id,
      ]);
      const state = assignmentMismatch({
        poStatus: po.status,
        poWasSent: po.sent_at !== null,
        vendorNamesNormalized: po.vendor_names_normalized,
        replacedBySameVendor: replaced.length > 0,
        answeredAt: po.answered_at,
        handledAt: po.mismatch_handled_at,
        workOrder: await readWorkOrder(db, id, po.work_order_id),
        alertHours: config.assignmentAlertHours,
        now,
      });
      if (state?.alert) mismatched.push(`${po.reference_code} (${state.state})`);
    }
    if (mismatched.length > 0) {
      alerts.push({ code: 's4_assignment_mismatch', severity: 'warn', detail: `${id}: S1 and S4 disagree about the vendor: ${named(mismatched.slice(0, 5), mismatched.length)}` });
    }

    const past = await count(
      `SELECT r.reference_code AS code FROM s4_rfqs r WHERE r.tenant_id = $1 AND r.status = 'open' AND r.deadline_at < $2
          AND NOT EXISTS (SELECT 1 FROM s4_purchase_orders p WHERE p.rfq_id = r.id AND p.status IN ${ACTIVE_PO}) ORDER BY r.deadline_at`,
      [id, now],
    );
    if (past.count > 0) {
      alerts.push({ code: 's4_rfq_past_deadline', severity: 'warn', detail: `${id}: ${past.count} request(s) past the deadline without a PO: ${named(past.codes, past.count)}` });
    }

    const open = await db.query<{ reference_code: string; work_order_id: string }>(
      `SELECT r.reference_code, r.work_order_id FROM s4_rfqs r WHERE r.tenant_id = $1 AND r.status = 'open'
          AND NOT EXISTS (SELECT 1 FROM s4_purchase_orders p WHERE p.rfq_id = r.id AND p.status IN ${ACTIVE_PO})`,
      [id],
    );
    const changed: string[] = [];
    for (const rfq of open) {
      const order = await readWorkOrder(db, id, rfq.work_order_id);
      if (!order || (order.assignee_ref ?? '').trim() !== '' || ['completed', 'cancelled'].includes(order.work_order_status)) changed.push(rfq.reference_code);
    }
    if (changed.length > 0) {
      alerts.push({ code: 's4_work_order_changed', severity: 'warn', detail: `${id}: the work order of ${named(changed.slice(0, 5), changed.length)} was assigned, completed or cancelled in S1; cancel the request or check it` });
    }

    const unreachable = await count(
      `SELECT v.code FROM s4_rfq_vendors v JOIN s4_rfqs r ON r.id = v.rfq_id WHERE v.tenant_id = $1 AND v.status = 'undeliverable' AND r.status = 'open' ORDER BY v.code`,
      [id],
    );
    // A refused or bounced purchase order is worse: the office believes the vendor is coming (laptop phase, finding 11).
    const ordersLost = await count(
      `SELECT p.reference_code AS code FROM s4_purchase_orders p
        WHERE p.tenant_id = $1 AND p.status IN ('approved','sent')
          AND EXISTS (SELECT 1 FROM s4_notifications n WHERE n.tenant_id = p.tenant_id AND n.purchase_order_id = p.id AND n.template_key = 'po_issue' AND n.status = 'undeliverable')
        ORDER BY p.reference_code`,
      [id],
    );
    if (unreachable.count + ordersLost.count > 0) {
      const lost = [
        ...(ordersLost.count > 0 ? [`${ordersLost.count} PO(s): ${named(ordersLost.codes, ordersLost.count)}; call the vendor`] : []),
        ...(unreachable.count > 0 ? [`${unreachable.count} invitation(s): ${named(unreachable.codes, unreachable.count)}`] : []),
      ];
      alerts.push({ code: 's4_vendor_unreachable', severity: 'warn', detail: `${id}: email did not reach the vendor for ${lost.join('; and for ')}; check the address in the S2 vendor list` });
    }

    const backlog = await db.query<{ open: string; oldest_hours: string | null }>(
      `SELECT count(*)::text AS open, EXTRACT(EPOCH FROM ($2::timestamptz - min(h.created_at))) / 3600 AS oldest_hours
         FROM hitl_tasks h JOIN workflow_runs wr ON wr.id = h.run_id AND wr.system_key = $3
        WHERE h.tenant_id = $1 AND h.decision IS NULL AND h.decided_at IS NULL`,
      [id, now, S4_SYSTEM_KEY],
    );
    const oldest = backlog[0]!.oldest_hours === null ? 0 : Number(backlog[0]!.oldest_hours);
    if (oldest > config.reviewAlertHours) {
      alerts.push({ code: 's4_review_backlog', severity: 'warn', detail: `${id}: ${backlog[0]!.open} S4 task(s) waiting for a person, oldest ${oldest.toFixed(1)}h (limit ${config.reviewAlertHours}h)` });
    }
  }
  return alerts;
}

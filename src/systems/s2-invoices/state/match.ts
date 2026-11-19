import { isUniqueViolation, PermanentError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { Db } from '../../../platform/state/db.ts';
import type { WorkOrderRow } from '../domain/checks.ts';
import { addInvoiceEvent, changeInvoiceStatus, type InvoiceStatus } from './invoices.ts';

export type MatchOutcome =
  | { ok: true; matchId: string }
  | { ok: false; reason: 'already_invoiced' | 'payable_duplicate' | 'status_changed' };

/**
 * Pairs an invoice with a work order and makes it payable, in one transaction.
 * The unique indexes are the real guard (one active invoice per work order,
 * one payable invoice per vendor + number): two workers that both passed the
 * checks cannot both get here. The pair is read back before it is reported
 * as done (context/rules.md §3.7).
 */
export async function recordMatch(
  db: Db,
  input: {
    tenantId: string;
    invoiceId: string;
    from: InvoiceStatus;
    workOrder: WorkOrderRow;
    matchedBy: 'system' | 'human';
    decidedBy?: string | null;
    overriddenChecks?: string[];
  },
): Promise<MatchOutcome> {
  let matchId = newId('s2mat');
  try {
    const moved = await db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO s2_invoice_matches (id, tenant_id, invoice_id, work_order_id, mr_reference, wo_snapshot, matched_by,
                                         decided_by, overridden_checks)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          matchId,
          input.tenantId,
          input.invoiceId,
          input.workOrder.work_order_id,
          input.workOrder.reference_code,
          JSON.stringify(input.workOrder),
          input.matchedBy,
          input.decidedBy ?? null,
          input.overriddenChecks ?? [],
        ],
      );
      const changed = await changeInvoiceStatus(tx, {
        tenantId: input.tenantId,
        invoiceId: input.invoiceId,
        from: input.from,
        to: 'matched',
        set: { matched_at: new Date(), mr_reference: input.workOrder.reference_code },
      });
      if (!changed) throw new StatusChanged();
      await addInvoiceEvent(tx, {
        tenantId: input.tenantId,
        invoiceId: input.invoiceId,
        eventType: 'matched',
        actorType: input.matchedBy === 'system' ? 'system' : 'human',
        actorId: input.decidedBy ?? null,
        reason: input.matchedBy === 'system' ? 'all_checks_passed' : 'hitl:approve',
        payload: {
          work_order_id: input.workOrder.work_order_id,
          reference: input.workOrder.reference_code,
          ...(input.overriddenChecks && input.overriddenChecks.length > 0 ? { overridden_checks: input.overriddenChecks } : {}),
        },
      });
      return true;
    });
    if (!moved) return { ok: false, reason: 'status_changed' };
  } catch (error) {
    if (error instanceof StatusChanged) return { ok: false, reason: 'status_changed' };
    if (isUniqueViolation(error, 's2_invoice_matches_one_per_work_order')) return { ok: false, reason: 'already_invoiced' };
    if (isUniqueViolation(error, 's2_invoices_one_payable')) return { ok: false, reason: 'payable_duplicate' };
    if (isUniqueViolation(error, 's2_invoice_matches_one_per_invoice')) {
      // Already matched by an earlier attempt of this same step (a crash after commit): read it back below.
      const existing = await db.query<{ id: string }>(
        `SELECT id FROM s2_invoice_matches WHERE tenant_id = $1 AND invoice_id = $2 AND status = 'active'`,
        [input.tenantId, input.invoiceId],
      );
      matchId = existing[0]?.id ?? matchId;
    } else {
      throw error;
    }
  }

  const check = await db.query<{ status: string; work_order_id: string }>(
    `SELECT i.status, m.work_order_id FROM s2_invoices i
       JOIN s2_invoice_matches m ON m.invoice_id = i.id AND m.status = 'active'
      WHERE i.tenant_id = $1 AND i.id = $2`,
    [input.tenantId, input.invoiceId],
  );
  if (check[0]?.status !== 'matched' || check[0].work_order_id !== input.workOrder.work_order_id) {
    throw new PermanentError(`match for invoice ${input.invoiceId} did not read back as matched`);
  }
  return { ok: true, matchId };
}

class StatusChanged extends Error {
  constructor() {
    super('invoice status changed concurrently');
  }
}

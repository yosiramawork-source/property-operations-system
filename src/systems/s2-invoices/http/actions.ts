import type { AuthContext } from '../../../platform/http/auth.ts';
import type { ServerDeps } from '../../../platform/http/server.ts';
import { decideTask } from '../../../platform/hitl/service.ts';
import { newId } from '../../../shared/ids.ts';
import { loadS2Config } from '../domain/config.ts';
import { buildExportCsv, sha256, type ExportRow } from '../domain/csv-export.ts';
import { decisionShapeProblem, REJECT_REASON_CODES, S2DecisionSchema, type RejectReasonCode } from '../domain/decision.ts';
import { addInvoiceEvent, changeInvoiceStatus, findInvoice, vendorById, workOrderById } from '../state/invoices.ts';
import { S2_SYSTEM_KEY } from '../system-key.ts';

/**
 * Actions on invoices, used by the pages. Each returns success or the status,
 * code and message to report. Rules the database also enforces are checked
 * here first, so a person gets a sentence instead of a constraint name.
 */
export type ActionResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; status: number; code: string; message: string };

function refuse<T extends object>(status: number, code: string, message: string): ActionResult<T> {
  return { ok: false, status, code, message };
}

const canAct = (auth: AuthContext): boolean => auth.role !== 'property_manager';

/** The open S2 task of an invoice, or null. */
export async function openTaskOf(deps: ServerDeps, invoiceId: string): Promise<{ id: string; reason: string; proposed: unknown } | null> {
  const rows = await deps.db.query<{ id: string; reason: string; proposed: unknown }>(
    `SELECT h.id, h.reason, h.proposed FROM hitl_tasks h
       JOIN s2_invoices i ON i.run_id = h.run_id AND i.tenant_id = h.tenant_id
      WHERE h.tenant_id = $1 AND i.id = $2 AND h.decision IS NULL AND h.decided_at IS NULL`,
    [deps.config.tenantId, invoiceId],
  );
  return rows[0] ?? null;
}

export async function decideInvoice(
  deps: ServerDeps,
  auth: AuthContext,
  invoiceId: string,
  input: unknown,
): Promise<ActionResult<{ resumed: boolean }>> {
  const tenantId = deps.config.tenantId;
  if (!canAct(auth)) return refuse(403, 'forbidden', 'property_manager cannot decide invoices');
  const parsed = S2DecisionSchema.safeParse(input);
  if (!parsed.success) {
    return refuse(400, 'invalid_body', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  const shape = decisionShapeProblem(parsed.data);
  if (shape) return refuse(400, 'invalid_body', shape);

  const invoice = await findInvoice(deps.db, tenantId, invoiceId);
  if (!invoice) return refuse(404, 'not_found', 'invoice not found');
  const task = await openTaskOf(deps, invoiceId);
  if (!task) return refuse(409, 'no_open_task', 'this invoice is not waiting for a decision');

  const payload = parsed.data.payload;
  if (payload.vendor_id && !(await vendorById(deps.db, tenantId, payload.vendor_id))) {
    return refuse(400, 'invalid_body', 'the chosen vendor does not exist');
  }
  if (payload.work_order_id && !(await workOrderById(deps.db, tenantId, payload.work_order_id))) {
    return refuse(400, 'invalid_body', 'the chosen work order does not exist');
  }
  if (parsed.data.decision === 'approve') {
    const missing = [
      invoice.vendor_id ? null : 'vendor',
      invoice.invoice_number_normalized ? null : 'invoice number',
      invoice.invoice_date ? null : 'invoice date',
      invoice.total_minor ? null : 'total',
      invoice.currency ? null : 'currency',
    ].filter(Boolean);
    if (missing.length > 0) {
      return refuse(400, 'fields_required', `correct the invoice first (missing: ${missing.join(', ')}), or reject it`);
    }
  }
  if (payload.duplicate_of) {
    const original = await findInvoice(deps.db, tenantId, payload.duplicate_of);
    if (!original || original.id === invoiceId) return refuse(400, 'invalid_body', 'the original invoice does not exist');
  }
  if (payload.currency) {
    const config = await loadS2Config(deps.db, tenantId);
    if (payload.currency.toUpperCase() !== config.currency) {
      return refuse(400, 'invalid_body', `this tenant pays in ${config.currency}; an invoice in another currency is rejected, not corrected`);
    }
  }

  try {
    const result = await decideTask(deps.db, {
      tenantId,
      taskId: task.id,
      decision: parsed.data.decision,
      payload,
      decidedBy: auth.actorId,
    });
    return { ok: true, resumed: result.resumed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/expired/.test(message)) return refuse(409, 'expired', message);
    if (/already decided/.test(message)) return refuse(409, 'already_decided', message);
    throw error;
  }
}

/**
 * Takes back a payable invoice before it is exported (design §11): the pair
 * with the work order is released, so the right invoice can take it.
 */
export async function rejectMatched(
  deps: ServerDeps,
  auth: AuthContext,
  invoiceId: string,
  input: { reasonCode?: string | undefined; note?: string | undefined },
): Promise<ActionResult> {
  const tenantId = deps.config.tenantId;
  if (!canAct(auth)) return refuse(403, 'forbidden', 'property_manager cannot reject invoices');
  if (!input.reasonCode || !(REJECT_REASON_CODES as readonly string[]).includes(input.reasonCode) || input.reasonCode === 'duplicate') {
    return refuse(400, 'invalid_body', 'choose a reason (to mark a duplicate, reject it from the review queue)');
  }
  if (!input.note || input.note.trim().length < 3) return refuse(400, 'invalid_body', 'write a short note: why is it rejected?');
  const done = await deps.db.tx(async (tx) => {
    const moved = await changeInvoiceStatus(tx, {
      tenantId,
      invoiceId,
      from: 'matched',
      to: 'rejected',
      set: { rejected_reason_code: input.reasonCode as RejectReasonCode, rejected_note: input.note!.trim() },
    });
    if (!moved) return false;
    await tx.query(
      `UPDATE s2_invoice_matches SET status = 'released', released_by = $3, released_reason = $4, released_at = now()
        WHERE tenant_id = $1 AND invoice_id = $2 AND status = 'active'`,
      [tenantId, invoiceId, auth.actorId, input.reasonCode],
    );
    await addInvoiceEvent(tx, { tenantId, invoiceId, eventType: 'match_released', actorType: 'human', actorId: auth.actorId, reason: input.reasonCode });
    await addInvoiceEvent(tx, {
      tenantId,
      invoiceId,
      eventType: 'rejected',
      actorType: 'human',
      actorId: auth.actorId,
      reason: input.reasonCode,
      payload: { note: input.note!.trim(), after: 'matched' },
    });
    return true;
  });
  return done ? { ok: true } : refuse(409, 'invalid_state', 'only a payable invoice that has not been exported can be taken back');
}

async function exportRows(deps: ServerDeps, batchId: string): Promise<ExportRow[]> {
  const rows = await deps.db.query<{
    id: string; vendor_name: string; invoice_number: string; invoice_date: string; due_date: string | null; currency: string;
    subtotal_minor: string | null; tax_minor: string | null; total_minor: string; matched_at: Date;
    mr_reference: string; matched_by: string; snapshot: { property_label?: string | null; unit_reference?: string | null };
  }>(
    `SELECT i.id, v.name AS vendor_name, i.invoice_number, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date,
            to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.currency, i.subtotal_minor::text, i.tax_minor::text,
            i.total_minor::text, i.matched_at, m.mr_reference, m.matched_by, m.wo_snapshot AS snapshot
       FROM s2_invoices i
       JOIN s2_vendors v ON v.id = i.vendor_id AND v.tenant_id = i.tenant_id
       JOIN s2_invoice_matches m ON m.invoice_id = i.id AND m.status = 'active'
      WHERE i.tenant_id = $1 AND i.export_batch_id = $2`,
    [deps.config.tenantId, batchId],
  );
  return rows.map((row) => ({
    batch_id: batchId,
    vendor_name: row.vendor_name,
    invoice_number: row.invoice_number,
    invoice_date: row.invoice_date,
    due_date: row.due_date,
    currency: row.currency,
    subtotal_minor: row.subtotal_minor === null ? null : Number(row.subtotal_minor),
    tax_minor: row.tax_minor === null ? null : Number(row.tax_minor),
    total_minor: Number(row.total_minor),
    mr_reference: row.mr_reference,
    property: row.snapshot.property_label ?? null,
    unit: row.snapshot.unit_reference ?? null,
    matched_by: row.matched_by,
    matched_at: new Date(row.matched_at),
    s2_invoice_id: row.id,
  }));
}

/**
 * Puts every payable invoice that is not yet exported into one batch, in one
 * transaction (design §12). An invoice lands in exactly one batch; after that
 * it never changes.
 */
export async function createExportBatch(deps: ServerDeps, auth: AuthContext): Promise<ActionResult<{ batchId: string; count: number }>> {
  const tenantId = deps.config.tenantId;
  if (!canAct(auth)) return refuse(403, 'forbidden', 'property_manager cannot export invoices');
  const batchId = newId('s2exp');
  const count = await deps.db.tx(async (tx) => {
    const ready = await tx.query<{ id: string; currency: string; total_minor: string }>(
      `SELECT id, currency, total_minor::text FROM s2_invoices
        WHERE tenant_id = $1 AND status = 'matched' AND export_batch_id IS NULL
        ORDER BY id FOR UPDATE`,
      [tenantId],
    );
    if (ready.length === 0) return 0;
    const totals: Record<string, number> = {};
    for (const row of ready) totals[row.currency] = (totals[row.currency] ?? 0) + Number(row.total_minor);
    // The batch row must exist before the invoices point to it; its checksum is
    // computed from the same stored rows the download will read.
    await tx.query(
      `INSERT INTO s2_export_batches (id, tenant_id, created_by, invoice_count, totals, csv_sha256)
       VALUES ($1,$2,$3,$4,$5,'pending')`,
      [batchId, tenantId, auth.actorId, ready.length, JSON.stringify(totals)],
    );
    for (const row of ready) {
      await tx.query(
        `UPDATE s2_invoices SET status = 'exported', export_batch_id = $3, exported_at = now(), updated_at = now()
          WHERE tenant_id = $1 AND id = $2 AND status = 'matched'`,
        [tenantId, row.id, batchId],
      );
      await addInvoiceEvent(tx, { tenantId, invoiceId: row.id, eventType: 'exported', actorType: 'human', actorId: auth.actorId, reason: batchId });
    }
    const csv = buildExportCsv(await exportRows({ ...deps, db: tx }, batchId));
    await tx.query('UPDATE s2_export_batches SET csv_sha256 = $3 WHERE tenant_id = $1 AND id = $2', [tenantId, batchId, sha256(csv)]);
    return ready.length;
  });
  if (count === 0) return refuse(409, 'nothing_to_export', 'there is no payable invoice to export');
  return { ok: true, batchId, count };
}

/**
 * The batch file, built again from stored data and checked against the
 * checksum taken when the batch was made (context/rules.md §3.7). A file that
 * no longer matches is refused, not served.
 */
export async function exportCsv(deps: ServerDeps, batchId: string): Promise<ActionResult<{ csv: string; filename: string }>> {
  const batch = await deps.db.query<{ csv_sha256: string; invoice_count: number }>(
    'SELECT csv_sha256, invoice_count FROM s2_export_batches WHERE tenant_id = $1 AND id = $2',
    [deps.config.tenantId, batchId],
  );
  if (!batch[0]) return refuse(404, 'not_found', 'export batch not found');
  const rows = await exportRows(deps, batchId);
  const csv = buildExportCsv(rows);
  if (rows.length !== batch[0].invoice_count || sha256(csv) !== batch[0].csv_sha256) {
    return refuse(500, 'export_changed', `batch ${batchId} no longer matches the file made when it was created; nothing was served`);
  }
  return { ok: true, csv, filename: `${S2_SYSTEM_KEY}-${batchId}.csv` };
}

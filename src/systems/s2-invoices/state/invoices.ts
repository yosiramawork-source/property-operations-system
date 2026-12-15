import { newId } from '../../../shared/ids.ts';
import type { Db } from '../../../platform/state/db.ts';
import type { CheckResult, InvoiceFields, VendorRef, WorkOrderRow } from '../domain/checks.ts';
import { ContractBrokenError, isBrokenContract } from '../../../shared/errors.ts';
import { normalizeVendorName } from '../../../shared/vendor-name.ts';

export type InvoiceStatus = 'received' | 'needs_review' | 'matched' | 'exported' | 'duplicate' | 'rejected';

/** Allowed moves of the domain status (S2 design §1.1). Anything else is a bug, not a state. */
const TRANSITIONS: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  received: ['needs_review', 'matched', 'duplicate'],
  needs_review: ['needs_review', 'matched', 'duplicate', 'rejected'],
  matched: ['exported', 'rejected'],
  exported: [],
  duplicate: [],
  rejected: [],
};

export function canMove(from: InvoiceStatus, to: InvoiceStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export type InvoiceRow = {
  id: string;
  tenant_id: string;
  run_id: string;
  event_id: string | null;
  source_external_id: string;
  sender_email: string | null;
  vendor_id: string | null;
  vendor_name_raw: string | null;
  invoice_number: string | null;
  invoice_number_normalized: string | null;
  invoice_date: string | null;
  due_date: string | null;
  currency: string | null;
  subtotal_minor: string | null;
  tax_minor: string | null;
  total_minor: string | null;
  amounts_source: 'extracted' | 'human';
  mr_reference: string | null;
  status: InvoiceStatus;
  review_reasons: string[];
  rejected_reason_code: string | null;
  rejected_note: string | null;
  duplicate_of: string | null;
  export_batch_id: string | null;
  matched_at: Date | null;
  exported_at: Date | null;
  created_at: Date;
};

const COLUMNS = `id, tenant_id, run_id, event_id, source_external_id, sender_email, vendor_id, vendor_name_raw,
  invoice_number, invoice_number_normalized, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date,
  to_char(due_date, 'YYYY-MM-DD') AS due_date, currency, subtotal_minor::text, tax_minor::text, total_minor::text,
  amounts_source, mr_reference, status, review_reasons, rejected_reason_code, rejected_note, duplicate_of,
  export_batch_id, matched_at, exported_at, created_at`;

export async function loadInvoice(db: Db, tenantId: string, invoiceId: string): Promise<InvoiceRow> {
  const rows = await db.query<InvoiceRow>(`SELECT ${COLUMNS} FROM s2_invoices WHERE tenant_id = $1 AND id = $2`, [
    tenantId,
    invoiceId,
  ]);
  if (!rows[0]) throw new Error(`invoice ${invoiceId} not found`);
  return rows[0];
}

export async function findInvoice(db: Db, tenantId: string, invoiceId: string): Promise<InvoiceRow | null> {
  const rows = await db.query<InvoiceRow>(`SELECT ${COLUMNS} FROM s2_invoices WHERE tenant_id = $1 AND id = $2`, [
    tenantId,
    invoiceId,
  ]);
  return rows[0] ?? null;
}

export function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

export type InvoiceEventType =
  | 'received'
  | 'text_read'
  | 'extracted'
  | 'checked'
  | 'review_opened'
  | 'decided'
  | 'matched'
  | 'duplicate_detected'
  | 'rejected'
  | 'match_released'
  | 'exported';

export async function addInvoiceEvent(
  db: Db,
  input: {
    tenantId: string;
    invoiceId: string;
    eventType: InvoiceEventType;
    actorType: 'system' | 'human';
    actorId?: string | null;
    reason?: string | null;
    payload?: unknown;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO s2_invoice_events (id, tenant_id, invoice_id, event_type, actor_type, actor_id, reason, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      newId('s2evt'),
      input.tenantId,
      input.invoiceId,
      input.eventType,
      input.actorType,
      input.actorId ?? null,
      input.reason ?? null,
      input.payload === undefined ? null : JSON.stringify(input.payload),
    ],
  );
}

/**
 * Moves the status only from the expected one, in one statement, so two
 * writers cannot both believe they made the same move.
 */
export async function changeInvoiceStatus(
  db: Db,
  input: { tenantId: string; invoiceId: string; from: InvoiceStatus; to: InvoiceStatus; set?: Record<string, unknown> },
): Promise<boolean> {
  if (!canMove(input.from, input.to)) throw new Error(`invoice status cannot move from ${input.from} to ${input.to}`);
  const extra = Object.entries(input.set ?? {});
  const assignments = extra.map(([column], index) => `${column} = $${index + 5}`);
  const rows = await db.query<{ id: string }>(
    `UPDATE s2_invoices SET status = $4, updated_at = now()${assignments.length > 0 ? `, ${assignments.join(', ')}` : ''}
      WHERE tenant_id = $1 AND id = $2 AND status = $3
      RETURNING id`,
    [input.tenantId, input.invoiceId, input.from, input.to, ...extra.map(([, value]) => value)],
  );
  return rows.length > 0;
}

/** Writes what was read (or corrected) onto the invoice, so lists and exports never re-derive it. */
export async function saveFields(
  db: Db,
  input: { tenantId: string; invoiceId: string; fields: InvoiceFields | null; vendorId: string | null; reviewReasons: string[] },
): Promise<void> {
  const f = input.fields;
  await db.query(
    `UPDATE s2_invoices
        SET vendor_id = $3, vendor_name_raw = $4, invoice_number = $5, invoice_number_normalized = $6,
            invoice_date = $7::date, due_date = $8::date, currency = $9, subtotal_minor = $10, tax_minor = $11,
            total_minor = $12, amounts_source = $13, mr_reference = $14, review_reasons = $15, updated_at = now()
      WHERE tenant_id = $1 AND id = $2`,
    [
      input.tenantId,
      input.invoiceId,
      input.vendorId,
      f?.vendorNameRaw ?? null,
      f?.invoiceNumber ?? null,
      f?.invoiceNumberNormalized ?? null,
      f?.invoiceDate ?? null,
      f?.dueDate ?? null,
      f?.currency ?? null,
      f?.subtotalMinor ?? null,
      f?.taxMinor ?? null,
      f?.totalMinor !== null && f?.totalMinor !== undefined && f.totalMinor > 0 ? f.totalMinor : null,
      f?.amountsSource ?? 'extracted',
      f && f.mrReferences.length === 1 ? f.mrReferences[0] : null,
      input.reviewReasons,
    ],
  );
}

export async function nextCheckRound(db: Db, invoiceId: string): Promise<number> {
  const rows = await db.query<{ next: string }>(
    'SELECT (COALESCE(MAX(round), 0) + 1)::text AS next FROM s2_invoice_checks WHERE invoice_id = $1',
    [invoiceId],
  );
  return Number(rows[0]?.next ?? 1);
}

export async function recordChecks(
  db: Db,
  input: { tenantId: string; invoiceId: string; round: number; results: readonly CheckResult[] },
): Promise<void> {
  for (const check of input.results) {
    await db.query(
      `INSERT INTO s2_invoice_checks (id, tenant_id, invoice_id, round, check_key, result, review_reason, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (invoice_id, round, check_key) DO NOTHING`,
      [
        newId('s2chk'),
        input.tenantId,
        input.invoiceId,
        input.round,
        check.key,
        check.result,
        check.result === 'fail' ? check.reason : null,
        check.detail === undefined ? null : JSON.stringify(check.detail),
      ],
    );
  }
}

type VendorDbRow = { id: string; name: string; normalized_name: string; normalized_aliases: string[] };

function toVendorRef(row: VendorDbRow | undefined): VendorRef | null {
  return row ? { id: row.id, name: row.name, names: [row.normalized_name, ...row.normalized_aliases] } : null;
}

export async function vendorByEmail(db: Db, tenantId: string, email: string | null): Promise<VendorRef | null> {
  if (!email) return null;
  const rows = await db.query<VendorDbRow>(
    `SELECT v.id, v.name, v.normalized_name, v.normalized_aliases
       FROM s2_vendor_emails e JOIN s2_vendors v ON v.id = e.vendor_id AND v.tenant_id = e.tenant_id
      WHERE e.tenant_id = $1 AND e.email = lower($2) AND v.is_active`,
    [tenantId, email],
  );
  return toVendorRef(rows[0]);
}

export async function vendorByName(db: Db, tenantId: string, normalized: string | null): Promise<VendorRef | null> {
  if (!normalized) return null;
  const rows = await db.query<VendorDbRow>(
    `SELECT id, name, normalized_name, normalized_aliases FROM s2_vendors
      WHERE tenant_id = $1 AND is_active AND (normalized_name = $2 OR $2 = ANY(normalized_aliases))`,
    [tenantId, normalized],
  );
  // The import keeps names unique per tenant; two hits would be a broken master, so trust neither.
  return rows.length === 1 ? toVendorRef(rows[0]) : null;
}

export async function vendorById(db: Db, tenantId: string, vendorId: string): Promise<VendorRef | null> {
  const rows = await db.query<VendorDbRow>(
    'SELECT id, name, normalized_name, normalized_aliases FROM s2_vendors WHERE tenant_id = $1 AND id = $2',
    [tenantId, vendorId],
  );
  return toVendorRef(rows[0]);
}

/**
 * Invoices this one may repeat (design §8). Rejected invoices are not compared,
 * and neither are invoices already marked as duplicates: they point to an
 * original, and treating one as an original made the original itself a
 * duplicate of its own copy (found in the first S2 wave, 19 November 2026).
 */
export async function findDuplicates(
  db: Db,
  input: {
    tenantId: string;
    invoiceId: string;
    vendorId: string | null;
    numberNormalized: string | null;
    totalMinor: number | null;
    currency: string | null;
    invoiceDate: string | null;
    windowDays: number;
  },
): Promise<{ exactDuplicateOf: string | null; sameNumberOtherTotal: string[]; sameTotalNearDate: string[] }> {
  const empty = { exactDuplicateOf: null, sameNumberOtherTotal: [], sameTotalNearDate: [] };
  if (!input.vendorId) return empty;
  const sameNumber = input.numberNormalized
    ? await db.query<{ id: string; total_minor: string | null; currency: string | null }>(
        `SELECT id, total_minor::text, currency FROM s2_invoices
          WHERE tenant_id = $1 AND id <> $2 AND vendor_id = $3 AND invoice_number_normalized = $4
            AND status NOT IN ('rejected','duplicate')
          ORDER BY created_at`,
        [input.tenantId, input.invoiceId, input.vendorId, input.numberNormalized],
      )
    : [];
  const exact = sameNumber.find(
    (row) => input.totalMinor !== null && Number(row.total_minor) === input.totalMinor && row.currency === input.currency,
  );
  const sameTotal =
    input.totalMinor !== null && input.invoiceDate
      ? await db.query<{ id: string }>(
          `SELECT id FROM s2_invoices
            WHERE tenant_id = $1 AND id <> $2 AND vendor_id = $3 AND total_minor = $4
              AND status NOT IN ('rejected','duplicate')
              AND invoice_number_normalized IS DISTINCT FROM $5
              AND invoice_date BETWEEN $6::date - $7::int AND $6::date + $7::int
            ORDER BY created_at`,
          [input.tenantId, input.invoiceId, input.vendorId, input.totalMinor, input.numberNormalized, input.invoiceDate, input.windowDays],
        )
      : [];
  return {
    exactDuplicateOf: exact?.id ?? null,
    sameNumberOtherTotal: exact ? [] : sameNumber.map((row) => row.id),
    sameTotalNearDate: sameTotal.map((row) => row.id),
  };
}

/** The earliest other invoice whose source file has exactly these bytes. */
export async function sameFileAs(db: Db, tenantId: string, invoiceId: string, checksum: string | null): Promise<string | null> {
  if (!checksum) return null;
  const rows = await db.query<{ invoice_id: string }>(
    `SELECT d.invoice_id FROM s2_invoice_documents d
       JOIN s2_invoices i ON i.id = d.invoice_id AND i.tenant_id = d.tenant_id
      WHERE d.tenant_id = $1 AND d.checksum_sha256 = $2 AND d.is_invoice_source AND d.invoice_id <> $3
        AND i.status NOT IN ('rejected','duplicate')
      ORDER BY i.created_at LIMIT 1`,
    [tenantId, checksum, invoiceId],
  );
  return rows[0]?.invoice_id ?? null;
}

const WORK_ORDER_COLUMNS = `request_id, reference_code, request_status, request_opened_at, property_id, property_label,
  unit_reference, work_order_id, work_order_status, assignee_type, assignee_ref, work_order_completed_at`;

export const WORK_ORDER_VIEW = 's1_work_order_lookup_v1';

/**
 * S1 data, only through its published contract (ADR-0011, schema §10). A view
 * that is missing or has changed is a broken contract, never "no such work
 * order": the run fails permanently and the pages answer 503.
 */
async function readWorkOrders(db: Db, where: string, params: unknown[]): Promise<WorkOrderRow[]> {
  try {
    return await db.query<WorkOrderRow>(`SELECT ${WORK_ORDER_COLUMNS} FROM ${WORK_ORDER_VIEW} l WHERE ${where}`, params);
  } catch (error) {
    throw isBrokenContract(error) ? new ContractBrokenError(WORK_ORDER_VIEW, error) : error;
  }
}

export async function workOrderByReference(db: Db, tenantId: string, reference: string): Promise<WorkOrderRow | null> {
  const rows = await readWorkOrders(db, 'l.tenant_id = $1 AND l.reference_code = $2', [tenantId, reference]);
  return rows[0] ?? null;
}

export async function workOrderById(db: Db, tenantId: string, workOrderId: string): Promise<WorkOrderRow | null> {
  const rows = await readWorkOrders(db, 'l.tenant_id = $1 AND l.work_order_id = $2', [tenantId, workOrderId]);
  return rows[0] ?? null;
}

/** The other invoice that holds the active match for this work order, if any. */
export async function workOrderHolder(db: Db, tenantId: string, workOrderId: string, invoiceId: string): Promise<string | null> {
  const rows = await db.query<{ invoice_id: string }>(
    `SELECT invoice_id FROM s2_invoice_matches
      WHERE tenant_id = $1 AND work_order_id = $2 AND status = 'active' AND invoice_id <> $3`,
    [tenantId, workOrderId, invoiceId],
  );
  return rows[0]?.invoice_id ?? null;
}

export type Candidate = WorkOrderRow & { vendor_matches: boolean };

/**
 * Work orders a person may pick when the invoice names none (design §9.3):
 * completed recently, not already invoiced, the invoice's vendor first. Never
 * chosen automatically.
 */
export async function candidateWorkOrders(
  db: Db,
  input: { tenantId: string; vendorNames: string[]; windowDays: number; limit?: number },
): Promise<Candidate[]> {
  const rows = await readWorkOrders(
    db,
    `l.tenant_id = $1 AND l.work_order_status = 'completed'
        AND l.work_order_completed_at >= now() - ($2::int * interval '1 day')
        AND NOT EXISTS (SELECT 1 FROM s2_invoice_matches m
                         WHERE m.tenant_id = l.tenant_id AND m.work_order_id = l.work_order_id AND m.status = 'active')
      ORDER BY l.work_order_completed_at DESC
      LIMIT 200`,
    [input.tenantId, input.windowDays],
  );
  return rows
    .map((row) => ({ ...row, vendor_matches: candidateVendorMatches(row, input.vendorNames) }))
    .sort((a, b) => Number(b.vendor_matches) - Number(a.vendor_matches))
    .slice(0, input.limit ?? 10);
}

function candidateVendorMatches(row: WorkOrderRow, vendorNames: string[]): boolean {
  if (vendorNames.length === 0 || row.assignee_type !== 'vendor' || !row.assignee_ref) return false;
  // Same normalisation as check 14, so "the vendor's" means the same thing in both places.
  return vendorNames.includes(normalizeVendorName(row.assignee_ref));
}

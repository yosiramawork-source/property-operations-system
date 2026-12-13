/**
 * S4's only ways into S1 and S2 (ADR-0011, ADR-0017 items 2–3, schema §13–§14):
 * the versioned views s1_work_order_lookup_v2, s1_property_lookup_v1 and
 * s2_vendor_lookup_v1. Always with tenant_id, read only, never the s1_* or
 * s2_* tables themselves.
 *
 * A missing view or a changed column is a broken contract, not "no work
 * order" or "no vendor": it fails permanently (DLQ, alert s4_contract_broken),
 * so no purchase order is ever sent on the strength of a view that changed.
 */
import type { Queryable } from '../../../platform/state/db.ts';
import { PermanentError } from '../../../shared/errors.ts';

export const WORK_ORDER_VIEW = 's1_work_order_lookup_v2';
export const PROPERTY_VIEW = 's1_property_lookup_v1';
export const VENDOR_VIEW = 's2_vendor_lookup_v1';

/** View -> column -> information_schema data_type, as S4 reads them. */
export const CONTRACTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  [WORK_ORDER_VIEW]: {
    tenant_id: 'text',
    request_id: 'text',
    reference_code: 'text',
    request_status: 'text',
    request_opened_at: 'timestamp with time zone',
    property_id: 'text',
    property_label: 'text',
    unit_reference: 'text',
    work_order_id: 'text',
    work_order_status: 'text',
    assignee_type: 'text',
    assignee_ref: 'text',
    work_order_completed_at: 'timestamp with time zone',
    issue_category: 'text',
    urgency: 'text',
    description_normalized: 'text',
  },
  [PROPERTY_VIEW]: {
    tenant_id: 'text',
    property_id: 'text',
    label: 'text',
    unit_reference: 'text',
    address_line1: 'text',
    city: 'text',
  },
  [VENDOR_VIEW]: {
    tenant_id: 'text',
    vendor_id: 'text',
    name: 'text',
    normalized_name: 'text',
    normalized_aliases: 'ARRAY',
    emails: 'ARRAY',
    is_active: 'boolean',
  },
};

/** What is wrong with each view, as plain lines; empty when all three hold (alert `s4_contract_broken`). */
export async function contractProblems(db: Queryable): Promise<string[]> {
  const rows = await db.query<{ table_name: string; column_name: string; data_type: string }>(
    `SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [Object.keys(CONTRACTS)],
  );
  const problems: string[] = [];
  for (const [view, columns] of Object.entries(CONTRACTS)) {
    const actual = new Map(rows.filter((row) => row.table_name === view).map((row) => [row.column_name, row.data_type]));
    if (actual.size === 0) {
      problems.push(`${view} is missing`);
      continue;
    }
    for (const [column, type] of Object.entries(columns)) {
      if (actual.get(column) !== type) problems.push(actual.has(column) ? `${view}.${column} is ${actual.get(column)}, expected ${type}` : `${view}.${column} is missing`);
    }
  }
  return problems;
}

async function readContract<T>(db: Queryable, view: string, sql: string, params: unknown[]): Promise<T[]> {
  try {
    return await db.query<T & Record<string, unknown>>(sql, params);
  } catch (error) {
    const code = (error as { code?: string }).code;
    // 42P01 undefined_table, 42703 undefined_column: the contract changed under us.
    if (code === '42P01' || code === '42703') {
      throw new PermanentError(`contract ${view} is broken: ${(error as Error).message}`, { contract: view });
    }
    throw error;
  }
}

/** One row of s1_work_order_lookup_v2. */
export type WorkOrderRow = {
  request_id: string;
  reference_code: string;
  request_status: string;
  request_opened_at: Date;
  property_id: string | null;
  property_label: string | null;
  unit_reference: string | null;
  work_order_id: string;
  work_order_status: string;
  assignee_type: string | null;
  assignee_ref: string | null;
  work_order_completed_at: Date | null;
  issue_category: string;
  urgency: string;
  description_normalized: string | null;
};

const WORK_ORDER_COLUMNS = Object.keys(CONTRACTS[WORK_ORDER_VIEW]!).filter((column) => column !== 'tenant_id').join(', ');

export async function readWorkOrder(db: Queryable, tenantId: string, workOrderId: string): Promise<WorkOrderRow | null> {
  const rows = await readContract<WorkOrderRow>(
    db,
    WORK_ORDER_VIEW,
    `SELECT ${WORK_ORDER_COLUMNS} FROM ${WORK_ORDER_VIEW} WHERE tenant_id = $1 AND work_order_id = $2`,
    [tenantId, workOrderId],
  );
  return rows[0] ?? null;
}

/** Work orders that are waiting for a vendor (design §2): the candidates of "request quotes". */
export async function readOpenWorkOrders(db: Queryable, tenantId: string): Promise<WorkOrderRow[]> {
  return readContract<WorkOrderRow>(
    db,
    WORK_ORDER_VIEW,
    `SELECT ${WORK_ORDER_COLUMNS} FROM ${WORK_ORDER_VIEW}
      WHERE tenant_id = $1 AND request_status IN ('triage_ready','awaiting_assignment')
        AND (assignee_ref IS NULL OR btrim(assignee_ref) = '')
      ORDER BY request_opened_at, work_order_id`,
    [tenantId],
  );
}

/** One row of s1_property_lookup_v1, the part S4 reads. */
export type PropertyRow = {
  property_id: string;
  label: string;
  unit_reference: string | null;
  address_line1: string | null;
  city: string | null;
};

export async function readProperty(db: Queryable, tenantId: string, propertyId: string): Promise<PropertyRow | null> {
  const rows = await readContract<PropertyRow>(
    db,
    PROPERTY_VIEW,
    `SELECT property_id, label, unit_reference, address_line1, city FROM ${PROPERTY_VIEW} WHERE tenant_id = $1 AND property_id = $2`,
    [tenantId, propertyId],
  );
  return rows[0] ?? null;
}

/** One row of s2_vendor_lookup_v1. */
export type VendorRow = {
  vendor_id: string;
  name: string;
  normalized_name: string;
  normalized_aliases: string[];
  emails: string[];
  is_active: boolean;
};

const VENDOR_COLUMNS = 'vendor_id, name, normalized_name, normalized_aliases, emails, is_active';

export async function readVendors(db: Queryable, tenantId: string, options: { activeOnly?: boolean } = {}): Promise<VendorRow[]> {
  return readContract<VendorRow>(
    db,
    VENDOR_VIEW,
    `SELECT ${VENDOR_COLUMNS} FROM ${VENDOR_VIEW} WHERE tenant_id = $1 ${options.activeOnly ? 'AND is_active' : ''} ORDER BY name, vendor_id`,
    [tenantId],
  );
}

export async function readVendor(db: Queryable, tenantId: string, vendorId: string): Promise<VendorRow | null> {
  const rows = await readContract<VendorRow>(
    db,
    VENDOR_VIEW,
    `SELECT ${VENDOR_COLUMNS} FROM ${VENDOR_VIEW} WHERE tenant_id = $1 AND vendor_id = $2`,
    [tenantId, vendorId],
  );
  return rows[0] ?? null;
}

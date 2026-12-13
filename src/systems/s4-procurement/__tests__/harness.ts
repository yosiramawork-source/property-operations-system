import path from 'node:path';
import { loadConfig, type Config } from '../../../platform/config.ts';
import { seedTenant, TEST_DATABASE_URL } from '../../../platform/state/__tests__/test-db.ts';
import type { Db } from '../../../platform/state/db.ts';
import { newId } from '../../../shared/ids.ts';
import { enableS2 } from '../../s2-invoices/state/tenant-setup.ts';
import { importVendors } from '../../s2-invoices/state/vendor-import.ts';
import { enableS4 } from '../state/tenant-setup.ts';

export const S1_ADDRESS = 'maintenance@example.com';
export const S2_ADDRESS = 'maintenance+invoices@example.com';
export const S4_ADDRESS = 'maintenance+procurement@example.com';
export const OFFICE = { name: 'Harbour Property Office', phone: '+1 555 0100', email: 'office@example.com' };

/** Three vendors with one address each, and one with two addresses. */
export const VENDOR_CSV = [
  'name,aliases,emails',
  'Budi Plumbing Services,Budi Plumbing;Budi,quotes@budiplumbing.example',
  'Spark Electrical Pty Ltd,Spark Electrical,quotes@spark.example',
  'Coolair HVAC,Coolair,office@coolair.example;quotes@coolair.example',
  'Delta Handyman,Delta,jobs@delta.example',
  '',
].join('\n');

export function s4TestConfig(tenantId: string, overrides: Record<string, string> = {}): Config {
  return loadConfig({
    DATABASE_URL: TEST_DATABASE_URL,
    TENANT_ID: tenantId,
    INTERNAL_API_TOKEN: 'test-token',
    MAIL_MODE: 'fixture',
    FIXTURE_EMAIL_DIR: path.join(process.cwd(), 'fixtures', 'email'),
    ATTACHMENT_DIR: path.join(process.cwd(), 'tmp', 'attachments-s4'),
    SMTP_HOST: 'localhost',
    SMTP_FROM: S1_ADDRESS,
    SELF_ADDRESSES: S1_ADDRESS,
    COORDINATOR_EMAILS: 'coordinator@example.com',
    LLM_MODE: 'fake',
    LLM_MODEL: 'fake-model',
    ...overrides,
  });
}

/** A tenant with S1, S2 (four vendors) and S4 switched on, and one S1 property. */
export async function seedS4(
  db: Db,
  tenantId: string,
  options: { s1Address?: string; s2Address?: string; s4Address?: string; locale?: string; fromAlias?: boolean; config?: Record<string, unknown> } = {},
): Promise<{ propertyId: string }> {
  const s1Address = options.s1Address ?? S1_ADDRESS;
  await seedTenant(db, { id: tenantId, inboundAddresses: [s1Address], ...(options.locale ? { locale: options.locale } : {}) });
  await enableS2(db, { tenantId, inboundAddresses: [options.s2Address ?? S2_ADDRESS], actor: 'test' });
  const result = await importVendors(db, { tenantId, csv: VENDOR_CSV, apply: true, actor: 'test' });
  if (result.failed.length > 0) throw new Error(`vendor seed failed: ${JSON.stringify(result.failed)}`);
  const s4Address = options.s4Address ?? S4_ADDRESS;
  await enableS4(db, {
    tenantId,
    inboundAddresses: [s4Address],
    officeContact: OFFICE,
    ...(options.fromAlias ? { fromAlias: s4Address } : {}),
    actor: 'test',
  });
  if (options.config) {
    await db.query(`UPDATE tenant_systems SET config = config || $2::jsonb WHERE tenant_id = $1 AND system_key = 's4-procurement'`, [tenantId, JSON.stringify(options.config)]);
  }
  const propertyId = newId('s1prp');
  await db.query(
    `INSERT INTO s1_properties (id, tenant_id, source, label, unit_reference, address_line1, city, country, normalized_address, aliases)
     VALUES ($1,$2,'manual','Harbour View Apartments','4B','12 Harbour Street','Sydney','AU','12 harbour street sydney',$3)`,
    [propertyId, tenantId, ['HVA']],
  );
  return { propertyId };
}

let counter = 0;

/** An S1 request with a work order waiting for a vendor, written straight to S1's tables (test fixture only). */
export async function addOpenWorkOrder(
  db: Db,
  tenantId: string,
  input: {
    propertyId?: string | null;
    reference?: string;
    requestStatus?: string;
    workOrderStatus?: string;
    urgency?: 'emergency' | 'urgent' | 'routine';
    assignee?: string | null;
    description?: string;
  } = {},
): Promise<{ requestId: string; workOrderId: string; reference: string }> {
  counter += 1;
  const requestId = newId('s1req');
  const workOrderId = newId('s1wo');
  const reference = input.reference ?? `MR-2026-${String(4000 + counter).padStart(4, '0')}`;
  await db.query(
    `INSERT INTO s1_requests (id, tenant_id, channel, reference_code, property_id, unit_reference, issue_category, urgency, urgency_source,
                              description_raw, description_normalized, status, opened_at)
     VALUES ($1,$2,'manual',$3,$4,'4B','plumbing',$5,'rule',$6,$6,$7,now())`,
    [
      requestId,
      tenantId,
      reference,
      input.propertyId ?? null,
      input.urgency ?? 'routine',
      input.description ?? `Kitchen tap leaking under the sink, tenant Jane on 0412 345 678 (${counter})`,
      input.requestStatus ?? 'awaiting_assignment',
    ],
  );
  await db.query(
    `INSERT INTO s1_work_orders (id, tenant_id, request_id, status, assignee_type, assignee_ref)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [workOrderId, tenantId, requestId, input.workOrderStatus ?? 'created', input.assignee ? 'vendor' : null, input.assignee ?? null],
  );
  return { requestId, workOrderId, reference };
}

/** Changes the S1 side of a work order, as a coordinator in S1 would (test fixture only). */
export async function changeWorkOrder(
  db: Db,
  workOrderId: string,
  change: { requestStatus?: string; workOrderStatus?: string; assignee?: string | null; urgency?: string },
): Promise<void> {
  if (change.workOrderStatus !== undefined || change.assignee !== undefined) {
    await db.query(
      `UPDATE s1_work_orders SET status = COALESCE($2, status),
              assignee_ref = CASE WHEN $3::boolean THEN $4 ELSE assignee_ref END,
              assignee_type = CASE WHEN $3::boolean THEN (CASE WHEN $4::text IS NULL THEN NULL ELSE 'vendor' END) ELSE assignee_type END,
              completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE completed_at END
        WHERE id = $1`,
      [workOrderId, change.workOrderStatus ?? null, change.assignee !== undefined, change.assignee ?? null],
    );
  }
  if (change.requestStatus !== undefined || change.urgency !== undefined) {
    await db.query(
      `UPDATE s1_requests SET status = COALESCE($2, status), urgency = COALESCE($3, urgency)
        WHERE id = (SELECT request_id FROM s1_work_orders WHERE id = $1)`,
      [workOrderId, change.requestStatus ?? null, change.urgency ?? null],
    );
  }
}

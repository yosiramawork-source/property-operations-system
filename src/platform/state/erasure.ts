import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';
import { newId } from '../../shared/ids.ts';

const TENANT_TABLES = [
  's4_events',
  's4_notifications',
  's4_message_checks',
  's4_extractions',
  's4_message_documents',
  's4_messages',
  's4_purchase_orders',
  's4_quotes',
  's4_rfq_vendors',
  's4_rfqs',
  's4_reference_counters',
  's3_lead_events',
  's3_notifications',
  's3_inquiry_checks',
  's3_extractions',
  's3_inquiries',
  's3_leads',
  's3_listings',
  's3_listing_imports',
  's3_reference_counters',
  's2_invoice_events',
  's2_invoice_matches',
  's2_invoice_checks',
  's2_extractions',
  's2_invoice_documents',
  's2_invoices',
  's2_export_batches',
  's2_vendor_emails',
  's2_vendors',
  's1_attachments',
  's1_duplicate_links',
  's1_notifications',
  's1_work_orders',
  's1_extractions',
  's1_request_events',
  's1_requests',
  's1_contacts',
  's1_properties',
  's1_reference_counters',
  'hitl_tasks',
  'dlq_items',
  'llm_calls',
  'workflow_steps',
  'workflow_runs',
  'idempotency_keys',
  'audit_log',
  'api_tokens',
  'tenant_systems',
  'integration_connections',
  'events',
] as const;

export type ErasureResult = {
  tenantId: string;
  applied: boolean;
  counts: Record<string, number>;
};

async function countTenantRows(db: Db, tenantId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of TENANT_TABLES) {
    const hasTenant = await db.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'tenant_id'
       ) AS exists`,
      [table],
    );
    if (!hasTenant[0]?.exists) continue;
    const rows = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ${table} WHERE tenant_id = $1`,
      [tenantId],
    );
    counts[table] = Number(rows[0]!.count);
  }
  return counts;
}

/**
 * Removes every row belonging to one tenant, plus its attachment directory, and
 * leaves a permanent record in `erasure_log` (which has no foreign key to
 * `tenants`, precisely so it survives this operation).
 */
export async function eraseTenant(
  db: Db,
  input: {
    tenantId: string;
    actor: string;
    attachmentDir: string;
    confirm: string;
    apply: boolean;
  },
): Promise<ErasureResult> {
  if (input.confirm !== input.tenantId) {
    throw new Error(
      `refusing to erase: --confirm must repeat the tenant id exactly (${input.tenantId})`,
    );
  }
  const exists = await db.query<{ id: string }>('SELECT id FROM tenants WHERE id = $1', [input.tenantId]);
  if (!exists[0]) throw new Error(`tenant ${input.tenantId} not found`);

  const counts = await countTenantRows(db, input.tenantId);
  if (!input.apply) return { tenantId: input.tenantId, applied: false, counts };

  await db.tx(async (client) => {
    // audit_log is append-only; its delete trigger steps aside only for the
    // tenant named here, and only for the life of this transaction (migration 007).
    await client.query(`SELECT set_config('app.erasing_tenant', $1, true)`, [input.tenantId]);
    await client.query('DELETE FROM tenants WHERE id = $1', [input.tenantId]);
    await client.query(
      `INSERT INTO erasure_log (id, tenant_id, actor, counts) VALUES ($1,$2,$3,$4)`,
      [newId('ers'), input.tenantId, input.actor, JSON.stringify(counts)],
    );
  });

  await rm(path.resolve(input.attachmentDir, input.tenantId), { recursive: true, force: true });

  return { tenantId: input.tenantId, applied: true, counts };
}

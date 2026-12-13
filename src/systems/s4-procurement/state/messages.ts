/**
 * Vendor messages and what is known about them (schema §4–§7): the message
 * row, its check rounds, and the invitations identification looks at.
 */
import type { Queryable } from '../../../platform/state/db.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { CheckResult } from '../domain/checks.ts';
import type { InvitationRef } from '../domain/identify.ts';

export type MessageRow = {
  id: string;
  tenant_id: string;
  run_id: string;
  event_id: string | null;
  message_id: string | null;
  in_reply_to: string | null;
  from_address: string;
  subject: string | null;
  body_text: string | null;
  rfq_vendor_id: string | null;
  rfq_vendor_source: string | null;
  sender_verified: boolean;
  purchase_order_id: string | null;
  message_kind: string | null;
  is_late: boolean;
  status: string;
  review_reasons: string[];
  overridden_checks: string[];
  resolution: string | null;
  decided_by: string | null;
  received_at: Date;
};

export async function messageForRun(db: Queryable, tenantId: string, runId: string): Promise<MessageRow> {
  const rows = await db.query<MessageRow>('SELECT * FROM s4_messages WHERE tenant_id = $1 AND run_id = $2', [tenantId, runId]);
  if (!rows[0]) throw new PermanentError(`no vendor message for run ${runId}`);
  return rows[0];
}

export async function loadMessage(db: Queryable, tenantId: string, messageId: string, options: { lock?: boolean } = {}): Promise<MessageRow | null> {
  const rows = await db.query<MessageRow>(`SELECT * FROM s4_messages WHERE tenant_id = $1 AND id = $2${options.lock ? ' FOR UPDATE' : ''}`, [tenantId, messageId]);
  return rows[0] ?? null;
}

/** Stores one round of check results; a repeated step overwrites its own round. */
export async function recordChecks(db: Queryable, input: { tenantId: string; messageId: string; round: number; results: readonly CheckResult[] }): Promise<void> {
  for (const result of input.results) {
    await db.query(
      `INSERT INTO s4_message_checks (id, tenant_id, message_id, round, check_key, result, review_reason, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (message_id, round, check_key) DO UPDATE SET result = EXCLUDED.result, review_reason = EXCLUDED.review_reason, detail = EXCLUDED.detail`,
      [newId('s4chk'), input.tenantId, input.messageId, input.round, result.key, result.result, result.reason ?? null, result.detail === undefined ? null : JSON.stringify(result.detail)],
    );
  }
}

export async function latestRound(db: Queryable, messageId: string): Promise<number> {
  const rows = await db.query<{ round: number | null }>('SELECT max(round) AS round FROM s4_message_checks WHERE message_id = $1', [messageId]);
  return rows[0]?.round ?? 0;
}

/** Failed checks of a round, by key. */
export async function failedChecks(db: Queryable, messageId: string, round: number): Promise<string[]> {
  const rows = await db.query<{ check_key: string }>(`SELECT check_key FROM s4_message_checks WHERE message_id = $1 AND round = $2 AND result = 'fail' ORDER BY check_key`, [messageId, round]);
  return rows.map((r) => r.check_key);
}

const INVITATION_REF = `SELECT v.id, v.code, v.vendor_email AS "vendorEmail", r.status AS "rfqStatus"
                          FROM s4_rfq_vendors v JOIN s4_rfqs r ON r.id = v.rfq_id AND r.tenant_id = v.tenant_id`;

export async function invitationsByIds(db: Queryable, tenantId: string, ids: readonly string[]): Promise<InvitationRef[]> {
  if (ids.length === 0) return [];
  return db.query<InvitationRef>(`${INVITATION_REF} WHERE v.tenant_id = $1 AND v.id = ANY($2::text[]) ORDER BY v.code`, [tenantId, [...ids]]);
}

export async function invitationsByCodes(db: Queryable, tenantId: string, codes: readonly string[]): Promise<InvitationRef[]> {
  if (codes.length === 0) return [];
  return db.query<InvitationRef>(`${INVITATION_REF} WHERE v.tenant_id = $1 AND v.code = ANY($2::text[]) ORDER BY v.code`, [tenantId, [...codes]]);
}

export async function invitationsByAddress(db: Queryable, tenantId: string, address: string): Promise<InvitationRef[]> {
  return db.query<InvitationRef>(`${INVITATION_REF} WHERE v.tenant_id = $1 AND v.vendor_email = $2 ORDER BY v.code`, [tenantId, address.trim().toLowerCase()]);
}

export async function purchaseOrdersByCodes(db: Queryable, tenantId: string, codes: readonly string[]): Promise<{ id: string; reference_code: string; rfq_vendor_id: string }[]> {
  if (codes.length === 0) return [];
  return db.query(`SELECT id, reference_code, rfq_vendor_id FROM s4_purchase_orders WHERE tenant_id = $1 AND reference_code = ANY($2::text[])`, [tenantId, [...codes]]);
}

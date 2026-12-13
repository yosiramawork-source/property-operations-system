import { normalizeMessageId } from '../../../platform/adapters/email/normalize.ts';
import { findNotificationsByMessageIds } from '../../../platform/notifications/send-once.ts';
import type { Db, Queryable } from '../../../platform/state/db.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { CheckResult, IdentityHint } from '../domain/checks.ts';
import { normalizeEmail, normalizeName, phoneKey } from '../domain/identity.ts';
import type { ListingRef, PropertyRef } from '../domain/listing-match.ts';
import type { ListingSnapshot } from '../domain/templates.ts';
import { S3_NOTIFICATIONS } from './notifications-table.ts';
import { readProperties } from './property-lookup.ts';

export type InquiryStatus = 'received' | 'needs_review' | 'attached' | 'not_a_lead';

export type InquiryRow = {
  id: string;
  tenant_id: string;
  run_id: string;
  event_id: string | null;
  message_id: string | null;
  in_reply_to: string | null;
  channel: 'direct' | 'portal';
  portal_key: string | null;
  from_address: string;
  reply_to_addresses: string[];
  reply_target: string | null;
  reply_target_source: 'from' | 'reply_to' | 'human' | null;
  subject: string | null;
  body_text: string | null;
  kind: string | null;
  listing_match: 'matched' | 'not_listed' | 'multiple' | 'none' | null;
  listing_match_source: 'scan' | 'human' | null;
  listing_id: string | null;
  listing_snapshot: ListingSnapshot | null;
  contact_name_as_written: string | null;
  contact_phone_as_written: string | null;
  contact_email_as_written: string | null;
  lead_id: string | null;
  lead_link_reason: string | null;
  status: InquiryStatus;
  review_reasons: string[];
  redirect_sent_at: Date | null;
  received_at: Date;
};

const COLUMNS = `id, tenant_id, run_id, event_id, message_id, in_reply_to, channel, portal_key, from_address, reply_to_addresses,
  reply_target, reply_target_source, subject, body_text, kind, listing_match, listing_match_source, listing_id, listing_snapshot,
  contact_name_as_written, contact_phone_as_written, contact_email_as_written, lead_id, lead_link_reason, status, review_reasons,
  redirect_sent_at, received_at`;

export async function inquiryForRun(db: Queryable, tenantId: string, runId: string): Promise<InquiryRow> {
  const rows = await db.query<InquiryRow>(`SELECT ${COLUMNS} FROM s3_inquiries WHERE tenant_id = $1 AND run_id = $2`, [tenantId, runId]);
  if (!rows[0]) throw new PermanentError(`no inquiry for run ${runId}`);
  return rows[0];
}

export async function loadInquiry(db: Queryable, tenantId: string, inquiryId: string): Promise<InquiryRow> {
  const rows = await db.query<InquiryRow>(`SELECT ${COLUMNS} FROM s3_inquiries WHERE tenant_id = $1 AND id = $2`, [tenantId, inquiryId]);
  if (!rows[0]) throw new PermanentError(`inquiry ${inquiryId} not found for this tenant`);
  return rows[0];
}

/** Moves an inquiry from one status to another, or does nothing when it is not in `from` any more. */
export async function changeInquiryStatus(
  db: Queryable,
  input: { tenantId: string; inquiryId: string; from: InquiryStatus[]; to: InquiryStatus; set?: Record<string, unknown> },
): Promise<boolean> {
  const allowed = new Set(['review_reasons', 'lead_id', 'lead_link_reason', 'not_a_lead_reason', 'not_a_lead_note']);
  const entries = Object.entries(input.set ?? {});
  for (const [column] of entries) if (!allowed.has(column)) throw new Error(`changeInquiryStatus cannot set ${column}`);
  const sets = entries.map(([column], index) => `${column} = $${index + 5}`);
  const rows = await db.query(
    `UPDATE s3_inquiries SET status = $3, updated_at = now()${sets.length > 0 ? `, ${sets.join(', ')}` : ''}
      WHERE tenant_id = $1 AND id = $2 AND status = ANY($4::text[])
      RETURNING id`,
    [input.tenantId, input.inquiryId, input.to, input.from, ...entries.map(([, value]) => value)],
  );
  return rows.length > 0;
}

export async function nextCheckRound(db: Queryable, inquiryId: string): Promise<number> {
  const rows = await db.query<{ round: number | null }>('SELECT MAX(round) AS round FROM s3_inquiry_checks WHERE inquiry_id = $1', [inquiryId]);
  return Number(rows[0]?.round ?? 0) + 1;
}

export async function latestCheckRound(db: Queryable, inquiryId: string): Promise<number> {
  return (await nextCheckRound(db, inquiryId)) - 1;
}

export async function recordChecks(db: Queryable, input: { tenantId: string; inquiryId: string; round: number; results: readonly CheckResult[] }): Promise<void> {
  for (const result of input.results) {
    await db.query(
      `INSERT INTO s3_inquiry_checks (id, tenant_id, inquiry_id, round, check_key, result, outcome, review_reason, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (inquiry_id, round, check_key) DO UPDATE
          SET result = EXCLUDED.result, outcome = EXCLUDED.outcome, review_reason = EXCLUDED.review_reason, detail = EXCLUDED.detail`,
      [
        newId('s3chk'),
        input.tenantId,
        input.inquiryId,
        input.round,
        result.key,
        result.result,
        result.outcome ?? null,
        result.reviewReason ?? null,
        result.detail === undefined ? null : JSON.stringify(result.detail),
      ],
    );
  }
}

/**
 * "Our own" addresses for the reply rule (design §3.2): the platform's
 * SELF_ADDRESSES and every system's inbound addresses, of every tenant.
 */
export async function ownAddresses(db: Queryable, selfAddresses: readonly string[]): Promise<string[]> {
  const rows = await db.query<{ address: string }>(
    `SELECT DISTINCT lower(addr) AS address
       FROM tenant_systems ts,
            jsonb_array_elements_text(CASE WHEN jsonb_typeof(ts.config -> 'inbound_addresses') = 'array'
                                           THEN ts.config -> 'inbound_addresses' ELSE '[]'::jsonb END) AS addr`,
  );
  return [...new Set([...selfAddresses.map((a) => a.toLowerCase()), ...rows.map((r) => r.address)])];
}

/** The vacancy list and the property view as the matcher reads them, plus the date of the last applied import. */
export async function listingFacts(db: Queryable, tenantId: string): Promise<{ listings: ListingRef[]; properties: PropertyRef[]; lastImportAt: Date | null }> {
  const properties = await readProperties(db, tenantId);
  const listings = await db.query<ListingRef>(
    'SELECT id, listing_code, property_id, status FROM s3_listings WHERE tenant_id = $1 ORDER BY listing_code',
    [tenantId],
  );
  const last = await db.query<{ applied_at: Date }>('SELECT max(applied_at) AS applied_at FROM s3_listing_imports WHERE tenant_id = $1', [tenantId]);
  return { listings, properties, lastImportAt: last[0]?.applied_at ?? null };
}

/** The facts that would be sent for one listing (rules §1.4), as of `importedAt`. */
export async function listingSnapshot(db: Queryable, tenantId: string, listingId: string, importedAt: Date): Promise<ListingSnapshot> {
  const rows = await db.query<{
    id: string;
    listing_code: string;
    unit_reference: string;
    property_snapshot: { label: string; address_line1: string | null; city: string | null };
    rent_minor: string;
    currency: string;
    available_from: string;
  }>(
    `SELECT id, listing_code, unit_reference, property_snapshot, rent_minor::text, currency, to_char(available_from, 'YYYY-MM-DD') AS available_from
       FROM s3_listings WHERE tenant_id = $1 AND id = $2`,
    [tenantId, listingId],
  );
  const row = rows[0];
  if (!row) throw new PermanentError(`listing ${listingId} not found for this tenant`);
  return {
    listing_id: row.id,
    listing_code: row.listing_code,
    label: row.property_snapshot.label,
    unit_reference: row.unit_reference,
    address_line1: row.property_snapshot.address_line1 ?? null,
    city: row.property_snapshot.city ?? null,
    rent_minor: Number(row.rent_minor),
    currency: row.currency,
    available_from: row.available_from,
    imported_at: importedAt.toISOString(),
  };
}

/** The Message-IDs this email answers: In-Reply-To and References, in canonical form. */
export async function threadIds(db: Queryable, inquiry: InquiryRow): Promise<string[]> {
  const rows = await db.query<{ references: string[] | null }>(`SELECT payload->'references' AS references FROM events WHERE id = $1`, [inquiry.event_id]);
  const references = Array.isArray(rows[0]?.references) ? rows[0]!.references : [];
  return [...new Set([inquiry.in_reply_to, ...references].map((id) => normalizeMessageId(id)).filter(Boolean))];
}

/**
 * The lead of the newest of our lead replies this email answers, with that
 * lead's status; `null` when it answers none. The Message-ID lookup is the
 * platform's (ADR-0017 item 6); which lead it means is S3's.
 */
export async function threadLead(db: Queryable, tenantId: string, ids: readonly string[]): Promise<{ lead_id: string; status: string } | null> {
  for (const sent of await findNotificationsByMessageIds(db, S3_NOTIFICATIONS, tenantId, ids)) {
    const leadId = sent.extra['lead_id'];
    if (!leadId) continue;
    const lead = await db.query<{ status: string }>('SELECT status FROM s3_leads WHERE tenant_id = $1 AND id = $2', [tenantId, leadId]);
    if (lead[0]) return { lead_id: leadId, status: lead[0].status };
  }
  return null;
}

/**
 * Which lead this email belongs to, as the data says now (design §7): a thread
 * to one of our replies, else an open lead with the same reply address, else a
 * new one. The lead is decided for good, under a lock, when it is recorded.
 */
export async function identityHint(db: Queryable, tenantId: string, inquiry: InquiryRow, replyTarget: string | null): Promise<IdentityHint> {
  const ids = await threadIds(db, inquiry);
  if (ids.length > 0) {
    const thread = await threadLead(db, tenantId, ids);
    if (thread && ['new', 'contacted', 'viewing_scheduled', 'applied'].includes(thread.status)) return { reason: 'thread', leadId: thread.lead_id };
  }
  const contact = normalizeEmail(replyTarget);
  if (contact) {
    const open = await db.query<{ id: string }>(
      `SELECT id FROM s3_leads WHERE tenant_id = $1 AND contact_email_normalized = $2 AND status IN ('new','contacted','viewing_scheduled','applied')`,
      [tenantId, contact],
    );
    if (open[0]) return { reason: 'same_email', leadId: open[0].id };
  }
  return { reason: 'new', leadId: null };
}

/** Other open leads with the same name (two words or more) or the same last 8 phone digits: hints, never merged. */
export async function samePersonHints(
  db: Queryable,
  tenantId: string,
  input: { name: string | null; phone: string | null; excludeLeadId: string | null },
): Promise<{ lead_id: string; signal: 'name' | 'phone' }[]> {
  const name = normalizeName(input.name);
  const phone = phoneKey(input.phone);
  if (!name && !phone) return [];
  const rows = await db.query<{ id: string; by_name: boolean; by_phone: boolean }>(
    `SELECT id, (contact_name_normalized = $2) AS by_name, (right(contact_phone_digits, 8) = $3) AS by_phone
       FROM s3_leads
      WHERE tenant_id = $1 AND status IN ('new','contacted','viewing_scheduled','applied')
        AND (contact_name_normalized = $2 OR right(contact_phone_digits, 8) = $3)
        AND id IS DISTINCT FROM $4
      ORDER BY created_at LIMIT 10`,
    [tenantId, name, phone, input.excludeLeadId],
  );
  return rows.flatMap((row) => [
    ...(row.by_name ? [{ lead_id: row.id, signal: 'name' as const }] : []),
    ...(row.by_phone ? [{ lead_id: row.id, signal: 'phone' as const }] : []),
  ]);
}

export type { Db };

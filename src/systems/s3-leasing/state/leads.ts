/**
 * Lead Recorder (design §7, AC-1): makes the inquiry part of exactly one lead.
 *
 * Order: a thread to one of our replies, then an open lead with the same reply
 * address, then a new lead. The whole decision runs in one transaction under
 * an advisory lock on (tenant, address), so two workers with two emails from
 * one person wait for each other instead of both opening a lead. The partial
 * unique index s3_leads_one_open_per_contact stays the last line: a lost race
 * is read back and joined, never an error.
 */
import type { Db, Queryable } from '../../../platform/state/db.ts';
import { BusinessRuleError, isUniqueViolation } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import { normalizeEmail, normalizeName } from '../domain/identity.ts';
import { addLeadEvent } from './events.ts';
import { changeInquiryStatus, threadIds, type InquiryRow } from './inquiries.ts';

const OPEN = ['new', 'contacted', 'viewing_scheduled', 'applied'];

export type LeadRow = {
  id: string;
  reference_code: string;
  status: string;
  contact_email_normalized: string | null;
  first_response_at: Date | null;
};

export async function loadLead(db: Queryable, tenantId: string, leadId: string): Promise<LeadRow> {
  const rows = await db.query<LeadRow>(
    'SELECT id, reference_code, status, contact_email_normalized, first_response_at FROM s3_leads WHERE tenant_id = $1 AND id = $2',
    [tenantId, leadId],
  );
  if (!rows[0]) throw new BusinessRuleError(`lead ${leadId} not found for this tenant`);
  return rows[0];
}

/** `LD-2026-0001`: one atomic upsert, never COUNT(*) (schema §10). */
export async function nextLeadCode(db: Queryable, tenantId: string, now: Date = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  const rows = await db.query<{ last_value: number }>(
    `INSERT INTO s3_reference_counters (tenant_id, year, last_value) VALUES ($1, $2, 1)
     ON CONFLICT (tenant_id, year) DO UPDATE SET last_value = s3_reference_counters.last_value + 1
     RETURNING last_value`,
    [tenantId, year],
  );
  return `LD-${year}-${String(rows[0]!.last_value).padStart(4, '0')}`;
}

export type AttachResult = { leadId: string; reason: 'thread' | 'same_email' | 'new' | 'human'; created: boolean };

async function attachWithin(
  tx: Db,
  inquiry: InquiryRow,
  input: { tenantId: string; contact: string | null; contactSource: 'from' | 'reply_to' | 'human' | null; name: string | null; phone: string | null; actor: { type: 'system' | 'human'; id: string | null } },
): Promise<AttachResult> {
  const contact = normalizeEmail(input.contact);
  if (contact) await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`s3lead:${input.tenantId}:${contact}`]);

  let previousLeadId: string | null = null;
  let leadId: string | null = null;
  let reason: AttachResult['reason'] = 'new';

  const ids = await threadIds(tx, inquiry);
  if (ids.length > 0) {
    const thread = await tx.query<{ lead_id: string; status: string }>(
      `SELECT n.lead_id, l.status FROM s3_notifications n JOIN s3_leads l ON l.id = n.lead_id AND l.tenant_id = n.tenant_id
        WHERE n.tenant_id = $1 AND n.provider_message_id = ANY($2::text[]) AND n.lead_id IS NOT NULL
        ORDER BY n.created_at DESC LIMIT 1`,
      [input.tenantId, ids],
    );
    if (thread[0] && OPEN.includes(thread[0].status)) {
      leadId = thread[0].lead_id;
      reason = 'thread';
    } else if (thread[0]) {
      previousLeadId = thread[0].lead_id;
    }
  }
  if (!leadId && contact) {
    const open = await tx.query<{ id: string }>(
      `SELECT id FROM s3_leads WHERE tenant_id = $1 AND contact_email_normalized = $2 AND status = ANY($3::text[])`,
      [input.tenantId, contact, OPEN],
    );
    if (open[0]) {
      leadId = open[0].id;
      reason = 'same_email';
    } else if (!previousLeadId) {
      const closed = await tx.query<{ id: string }>(
        `SELECT id FROM s3_leads WHERE tenant_id = $1 AND contact_email_normalized = $2 ORDER BY closed_at DESC NULLS LAST LIMIT 1`,
        [input.tenantId, contact],
      );
      previousLeadId = closed[0]?.id ?? null;
    }
  }

  let created = false;
  if (!leadId) {
    leadId = newId('s3lead');
    const code = await nextLeadCode(tx, input.tenantId);
    await tx.query(
      `INSERT INTO s3_leads (id, tenant_id, reference_code, contact_email, contact_email_normalized, contact_email_source,
                             contact_name, contact_name_normalized, contact_phone, contact_phone_digits, first_channel, portal_key,
                             status, previous_lead_id, first_inquiry_at, last_inquiry_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'new',$13,$14,$14)`,
      [
        leadId,
        input.tenantId,
        code,
        input.contact,
        contact,
        contact ? input.contactSource : null,
        input.name,
        normalizeName(input.name),
        input.phone,
        input.phone ? input.phone.replace(/\D/g, '') || null : null,
        inquiry.channel,
        inquiry.portal_key,
        previousLeadId,
        inquiry.received_at,
      ],
    );
    created = true;
    if (input.contactSource === 'human') reason = 'human';
    await addLeadEvent(tx, {
      tenantId: input.tenantId,
      leadId,
      inquiryId: inquiry.id,
      eventType: 'lead_created',
      actorType: input.actor.type,
      actorId: input.actor.id,
      reason,
      payload: { reference_code: code, channel: inquiry.channel, ...(previousLeadId ? { previous_lead_id: previousLeadId } : {}) },
    });
  } else {
    await tx.query(
      `UPDATE s3_leads SET last_inquiry_at = GREATEST(last_inquiry_at, $3), updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [input.tenantId, leadId, inquiry.received_at],
    );
  }

  const moved = await changeInquiryStatus(tx, {
    tenantId: input.tenantId,
    inquiryId: inquiry.id,
    from: ['received', 'needs_review'],
    to: 'attached',
    set: { lead_id: leadId, lead_link_reason: reason, review_reasons: [] },
  });
  if (!moved) throw new BusinessRuleError(`inquiry ${inquiry.id} changed while it was being attached to a lead`);
  await addLeadEvent(tx, {
    tenantId: input.tenantId,
    leadId,
    inquiryId: inquiry.id,
    eventType: 'inquiry_attached',
    actorType: input.actor.type,
    actorId: input.actor.id,
    reason,
  });
  return { leadId, reason, created };
}

/** Attaches the inquiry to its lead; a retry of an already attached inquiry returns the same lead. */
export async function attachToLead(
  db: Db,
  inquiry: InquiryRow,
  input: { tenantId: string; contact: string | null; contactSource: 'from' | 'reply_to' | 'human' | null; name: string | null; phone: string | null; actor: { type: 'system' | 'human'; id: string | null } },
): Promise<AttachResult> {
  if (inquiry.status === 'attached' && inquiry.lead_id) {
    return { leadId: inquiry.lead_id, reason: (inquiry.lead_link_reason ?? 'new') as AttachResult['reason'], created: false };
  }
  try {
    return await db.tx((tx) => attachWithin(tx, inquiry, input));
  } catch (error) {
    // The lock makes this rare; the index makes it harmless: someone else opened the lead first.
    if (isUniqueViolation(error, 's3_leads_one_open_per_contact')) return db.tx((tx) => attachWithin(tx, inquiry, input));
    throw error;
  }
}

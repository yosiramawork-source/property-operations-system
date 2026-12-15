/**
 * Recording a quote (design §6, §9). One active quote per invitation is a
 * unique index; the system on its own never replaces one (check 12 sends a
 * second quote to a person), a person's decision does, in the same
 * transaction.
 */
import type { Db } from '../../../platform/state/db.ts';
import { isUniqueViolation } from '../../../shared/errors.ts';
import { newId } from '../../../shared/ids.ts';
import type { QuoteValues } from '../domain/checks.ts';
import { addS4Event } from './events.ts';

export type RecordQuoteInput = {
  tenantId: string;
  messageId: string;
  rfqVendorId: string;
  values: QuoteValues;
  totalSource: 'model' | 'human';
  /** The person who decided, or null when the system records on its own. */
  recordedBy: string | null;
  overriddenChecks: readonly string[];
};

export type RecordQuoteResult =
  | { ok: true; quoteId: string; replaced: string | null }
  | { ok: false; reason: 'rfq_not_open' | 'revised_quote' | 'no_total' | 'conditional_needs_person' };

export async function recordQuote(db: Db, input: RecordQuoteInput): Promise<RecordQuoteResult> {
  const { values } = input;
  if (values.totalMinor === null || values.totalMinor <= 0) return { ok: false, reason: 'no_total' };
  if (values.isConditional && input.recordedBy === null) return { ok: false, reason: 'conditional_needs_person' };
  try {
    return await db.tx(async (tx) => {
      const invitation = await tx.query<{ id: string; rfq_id: string; status: string }>(
        'SELECT id, rfq_id, status FROM s4_rfq_vendors WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
        [input.tenantId, input.rfqVendorId],
      );
      if (!invitation[0]) return { ok: false as const, reason: 'rfq_not_open' as const };
      const rfq = await tx.query<{ status: string }>('SELECT status FROM s4_rfqs WHERE tenant_id = $1 AND id = $2', [input.tenantId, invitation[0].rfq_id]);
      if (rfq[0]?.status !== 'open') return { ok: false as const, reason: 'rfq_not_open' as const };

      const active = await tx.query<{ id: string }>(`SELECT id FROM s4_quotes WHERE tenant_id = $1 AND rfq_vendor_id = $2 AND status = 'active'`, [input.tenantId, input.rfqVendorId]);
      if (active[0] && input.recordedBy === null) return { ok: false as const, reason: 'revised_quote' as const };
      if (active[0]) {
        await tx.query(`UPDATE s4_quotes SET status = 'superseded', updated_at = now() WHERE id = $1`, [active[0].id]);
      }
      const quoteId = newId('s4quo');
      await tx.query(
        `INSERT INTO s4_quotes (id, tenant_id, rfq_vendor_id, message_id, total_minor, currency, currency_assumed, total_as_written, total_source,
                                subtotal_minor, tax_minor, tax_status, available_from, available_from_as_written, valid_until, valid_until_as_written,
                                is_conditional, condition_as_written, is_late, status, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'active',$20)`,
        [
          quoteId,
          input.tenantId,
          input.rfqVendorId,
          input.messageId,
          values.totalMinor,
          values.currency,
          values.currencyAssumed,
          values.totalAsWritten,
          input.totalSource,
          values.subtotalMinor,
          values.taxMinor,
          values.taxStatus,
          values.availableFrom,
          values.availableFromAsWritten,
          values.validUntil,
          values.validUntilAsWritten,
          values.isConditional,
          values.conditionAsWritten,
          values.isLate,
          input.recordedBy,
        ],
      );
      await tx.query(
        `UPDATE s4_messages SET status = 'recorded', rfq_vendor_id = $3, sender_verified = true, overridden_checks = $4, decided_by = $5,
                processed_at = COALESCE(processed_at, now()), updated_at = now()
          WHERE tenant_id = $1 AND id = $2`,
        [input.tenantId, input.messageId, input.rfqVendorId, [...input.overriddenChecks], input.recordedBy],
      );
      await tx.query(
        `UPDATE s4_rfq_vendors SET status = 'quoted', updated_at = now(),
                first_reply_at = COALESCE(first_reply_at, (SELECT received_at FROM s4_messages WHERE id = $3))
          WHERE tenant_id = $1 AND id = $2 AND status IN ('sent','declined','undeliverable')`,
        [input.tenantId, input.rfqVendorId, input.messageId],
      );
      if (active[0]) {
        await addS4Event(tx, {
          tenantId: input.tenantId,
          rfqId: invitation[0].rfq_id,
          rfqVendorId: input.rfqVendorId,
          messageId: input.messageId,
          eventType: 'quote_replaced',
          actorType: 'human',
          actorId: input.recordedBy,
          payload: { replaced: active[0].id, by: quoteId },
        });
      }
      await addS4Event(tx, {
        tenantId: input.tenantId,
        rfqId: invitation[0].rfq_id,
        rfqVendorId: input.rfqVendorId,
        messageId: input.messageId,
        eventType: 'quote_recorded',
        actorType: input.recordedBy ? 'human' : 'system',
        actorId: input.recordedBy,
        payload: {
          quote_id: quoteId,
          total_minor: values.totalMinor,
          currency: values.currency,
          tax_status: values.taxStatus,
          total_source: input.totalSource,
          conditional: values.isConditional,
          late: values.isLate,
          overridden_checks: input.overriddenChecks,
        },
      });
      return { ok: true as const, quoteId, replaced: active[0]?.id ?? null };
    });
  } catch (error) {
    // Two emails from one vendor at the same moment: the loser goes to a person.
    if (isUniqueViolation(error, 's4_quotes_one_active')) return { ok: false, reason: 'revised_quote' };
    throw error;
  }
}

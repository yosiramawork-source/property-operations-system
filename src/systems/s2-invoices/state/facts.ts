import type { Db } from '../../../platform/state/db.ts';
import type { InvoiceFacts, InvoiceFields } from '../domain/checks.ts';
import type { S2Config } from '../domain/config.ts';
import { dateInZone } from '../../../shared/dates.ts';
import { normalizeVendorName } from '../../../shared/vendor-name.ts';
import {
  findDuplicates,
  sameFileAs,
  vendorByEmail,
  vendorById,
  vendorByName,
  workOrderByReference,
  workOrderHolder,
  type InvoiceRow,
} from './invoices.ts';

/**
 * Everything the checks need from the database, gathered in one place, so the
 * checks themselves stay pure (domain/checks.ts). Reads S1 only through
 * s1_work_order_lookup_v1.
 */
export async function gatherFacts(
  db: Db,
  input: {
    tenantId: string;
    timezone: string;
    invoice: InvoiceRow;
    fields: InvoiceFields | null;
    config: S2Config;
    sourceChecksum: string | null;
    vendorChosenId?: string | null;
    now?: Date;
  },
): Promise<InvoiceFacts> {
  const now = input.now ?? new Date();
  const today = dateInZone(now, input.timezone);
  const sameChecksumOf = await sameFileAs(db, input.tenantId, input.invoice.id, input.sourceChecksum);
  const base: InvoiceFacts = {
    vendorByEmail: null,
    vendorByName: null,
    vendorChosen: null,
    sameChecksumOf,
    exactDuplicateOf: null,
    sameNumberOtherTotal: [],
    sameTotalNearDate: [],
    workOrder: null,
    workOrderHeldBy: null,
    requestOpenedDate: null,
    today,
  };
  const fields = input.fields;
  if (!fields) return base;

  const chosen = input.vendorChosenId ? await vendorById(db, input.tenantId, input.vendorChosenId) : null;
  const byEmail = await vendorByEmail(db, input.tenantId, input.invoice.sender_email);
  const byName = fields.vendorNameRaw ? await vendorByName(db, input.tenantId, normalizeVendorName(fields.vendorNameRaw)) : null;
  const vendor = chosen ?? (byEmail && byName && byEmail.id !== byName.id ? null : byEmail ?? byName);

  const duplicates = await findDuplicates(db, {
    tenantId: input.tenantId,
    invoiceId: input.invoice.id,
    vendorId: vendor?.id ?? null,
    numberNormalized: fields.invoiceNumberNormalized,
    totalMinor: fields.totalMinor,
    currency: fields.currency,
    invoiceDate: fields.invoiceDate,
    windowDays: input.config.duplicateWindowDays,
  });

  const workOrder = fields.mrReferences.length === 1 ? await workOrderByReference(db, input.tenantId, fields.mrReferences[0]!) : null;
  const holder = workOrder ? await workOrderHolder(db, input.tenantId, workOrder.work_order_id, input.invoice.id) : null;

  return {
    ...base,
    vendorByEmail: byEmail,
    vendorByName: byName,
    vendorChosen: chosen,
    exactDuplicateOf: duplicates.exactDuplicateOf,
    sameNumberOtherTotal: duplicates.sameNumberOtherTotal,
    sameTotalNearDate: duplicates.sameTotalNearDate,
    workOrder,
    workOrderHeldBy: holder,
    requestOpenedDate: workOrder ? dateInZone(new Date(workOrder.request_opened_at), input.timezone) : null,
  };
}

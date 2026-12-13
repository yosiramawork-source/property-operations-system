/**
 * The sixteen deterministic checks and the gate (S2 design §6, §10). Pure
 * functions: the pipeline gathers the facts from the database, these decide.
 * Every check is recorded with its result, so "why is this invoice waiting?"
 * is answered from data, not from code.
 */
import type { HitlReason } from '../../../platform/orchestration/types.ts';
import type { S2Config } from './config.ts';
import { addDays, parseInvoiceDate } from './dates.ts';
import type { InvoiceExtraction } from './extraction-schema.ts';
import { exponentOf, lineProductMatches, parseAmount, resolveCurrency, type AmountResult } from './money.ts';
import { containsWrittenAmount, findMrReferences, normalizeInvoiceNumber, normalizeVendorName } from './normalize.ts';

export type TextStatus = 'ok' | 'no_text' | 'encrypted' | 'corrupt' | 'too_large' | 'too_long' | 'not_read';

export const CHECK_KEYS = [
  'text_readable',
  'extraction_valid',
  'is_invoice',
  'required_fields',
  'amounts_in_text',
  'arithmetic',
  'currency',
  'dates',
  'vendor_known',
  'not_duplicate',
  'mr_reference',
  'work_order_exists',
  'work_order_completed',
  'work_order_vendor',
  'work_order_free',
  'threshold',
] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];

export type ReviewReason =
  | 'unreadable'
  | 'extraction_failed'
  | 'not_an_invoice'
  | 'missing_fields'
  | 'amount_not_in_text'
  | 'arithmetic_mismatch'
  | 'currency_mismatch'
  | 'date_conflict'
  | 'unknown_vendor'
  | 'vendor_conflict'
  | 'possible_duplicate'
  | 'no_reference'
  | 'multiple_references'
  | 'reference_not_found'
  | 'work_not_completed'
  | 'vendor_mismatch'
  | 'already_invoiced'
  | 'threshold_exceeded';

/** Which platform HITL reason each review reason is filed under (design §6). */
export const PLATFORM_REASON: Record<ReviewReason, HitlReason> = {
  unreadable: 'low_confidence',
  extraction_failed: 'low_confidence',
  not_an_invoice: 'rule_conflict',
  missing_fields: 'low_confidence',
  amount_not_in_text: 'rule_conflict',
  arithmetic_mismatch: 'rule_conflict',
  currency_mismatch: 'rule_conflict',
  date_conflict: 'rule_conflict',
  unknown_vendor: 'master_data_change',
  vendor_conflict: 'rule_conflict',
  possible_duplicate: 'possible_duplicate',
  no_reference: 'rule_conflict',
  multiple_references: 'rule_conflict',
  reference_not_found: 'rule_conflict',
  work_not_completed: 'rule_conflict',
  vendor_mismatch: 'rule_conflict',
  already_invoiced: 'possible_duplicate',
  threshold_exceeded: 'threshold_exceeded',
};

const PLATFORM_PRIORITY: HitlReason[] = [
  'possible_duplicate',
  'master_data_change',
  'rule_conflict',
  'threshold_exceeded',
  'low_confidence',
];

export type CheckResult = {
  key: CheckKey;
  result: 'pass' | 'fail' | 'skip';
  reason?: ReviewReason;
  detail?: Record<string, unknown>;
};

/** The facts an invoice is judged on, from the extraction or from a person's correction. */
export type InvoiceFields = {
  documentType: string;
  vendorNameRaw: string | null;
  invoiceNumber: string | null;
  invoiceNumberNormalized: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string | null;
  currencyAssumed: boolean;
  currencyUnknown: string | null;
  subtotalMinor: number | null;
  taxMinor: number | null;
  totalMinor: number | null;
  /** As written, for the "is it really in the document" check. Null when a person typed the amounts. */
  amountsWritten: { subtotal: string | null; tax: string | null; total: string | null } | null;
  amountProblems: { field: string; reason: string }[];
  negative: boolean;
  lines: { amountMinor: number | null; quantity: string | null; unitPriceMinor: number | null }[];
  amountsSource: 'extracted' | 'human';
  mrReferences: string[];
  modelReferencesIgnored: string[];
};

export type VendorRef = { id: string; name: string; names: string[] };

/** One row of s1_work_order_lookup_v1 (systems/s2-invoices/context/schema.md §10). */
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
};

export type InvoiceFacts = {
  vendorByEmail: VendorRef | null;
  vendorByName: VendorRef | null;
  /** A vendor a person chose while correcting the invoice; it overrides both signals. */
  vendorChosen: VendorRef | null;
  sameChecksumOf: string | null;
  exactDuplicateOf: string | null;
  sameNumberOtherTotal: string[];
  sameTotalNearDate: string[];
  workOrder: WorkOrderRow | null;
  /** Another invoice that already holds the active match for this work order. */
  workOrderHeldBy: string | null;
  /** The date the S1 request was opened, in the tenant's time zone. */
  requestOpenedDate: string | null;
  /** Today in the tenant's time zone. */
  today: string;
};

function amount(written: string | null, config: S2Config, currency: string): AmountResult | null {
  if (written === null) return null;
  return parseAmount(written, config.numberFormat, exponentOf(currency));
}

/**
 * Reads the model's copy into numbers and dates. Nothing here is decided yet:
 * the problems found are reported by the checks.
 */
export function fieldsFromExtraction(extraction: InvoiceExtraction, mrSearchText: string, config: S2Config): InvoiceFields {
  const currency = resolveCurrency(extraction.currency_as_written, config.currency);
  const exponentCurrency = currency.ok ? currency.currency : config.currency;
  const problems: InvoiceFields['amountProblems'] = [];
  let negative = false;
  const read = (field: string, written: string | null): number | null => {
    const result = amount(written, config, exponentCurrency);
    if (result === null) return null;
    if (result.ok) return result.minor;
    if (result.reason === 'negative') negative = true;
    problems.push({ field, reason: result.reason });
    return null;
  };

  const subtotalMinor = read('subtotal', extraction.amounts_as_written.subtotal);
  const taxMinor = read('tax', extraction.amounts_as_written.tax);
  const totalMinor = read('total', extraction.amounts_as_written.total);
  const lines = extraction.lines.map((line, index) => ({
    amountMinor: read(`lines.${index}.amount`, line.amount),
    quantity: line.quantity,
    unitPriceMinor: read(`lines.${index}.unit_price`, line.unit_price),
  }));

  const mrReferences = findMrReferences(mrSearchText);
  const modelReferencesIgnored = extraction.work_order_references
    .flatMap((reference) => findMrReferences(reference).length > 0 ? findMrReferences(reference) : [reference])
    .filter((reference) => !mrReferences.includes(reference));

  return {
    documentType: extraction.document_type,
    vendorNameRaw: extraction.vendor_name,
    invoiceNumber: extraction.invoice_number,
    invoiceNumberNormalized: extraction.invoice_number ? normalizeInvoiceNumber(extraction.invoice_number) || null : null,
    invoiceDate: parseInvoiceDate(extraction.invoice_date_as_written, config.dateOrder),
    dueDate: parseInvoiceDate(extraction.due_date_as_written, config.dateOrder),
    currency: currency.ok ? currency.currency : null,
    currencyAssumed: currency.ok ? currency.assumed : false,
    currencyUnknown: currency.ok ? null : currency.written,
    subtotalMinor,
    taxMinor,
    totalMinor,
    amountsWritten: { ...extraction.amounts_as_written },
    amountProblems: problems,
    negative,
    lines,
    amountsSource: 'extracted',
    mrReferences,
    modelReferencesIgnored,
  };
}

/** A person's correction (design §11): typed values replace what was read; typed amounts are in minor units. */
export type HumanEdit = {
  vendor_id?: string | undefined;
  invoice_number?: string | undefined;
  invoice_date?: string | undefined;
  due_date?: string | undefined;
  currency?: string | undefined;
  subtotal_minor?: number | undefined;
  tax_minor?: number | undefined;
  total_minor?: number | undefined;
  mr_reference?: string | undefined;
};

export function applyHumanEdit(base: InvoiceFields | null, edit: HumanEdit, config: S2Config): InvoiceFields {
  const start: InvoiceFields = base ?? {
    documentType: 'invoice',
    vendorNameRaw: null,
    invoiceNumber: null,
    invoiceNumberNormalized: null,
    invoiceDate: null,
    dueDate: null,
    currency: config.currency,
    currencyAssumed: true,
    currencyUnknown: null,
    subtotalMinor: null,
    taxMinor: null,
    totalMinor: null,
    amountsWritten: null,
    amountProblems: [],
    negative: false,
    lines: [],
    amountsSource: 'human',
    mrReferences: [],
    modelReferencesIgnored: [],
  };
  const fields: InvoiceFields = { ...start, amountProblems: [...start.amountProblems] };
  // A person who corrects an invoice has read it: whatever kind of document the
  // model thought it was, it is now treated as an invoice.
  fields.documentType = 'invoice';
  fields.negative = false;
  if (edit.invoice_number !== undefined) {
    fields.invoiceNumber = edit.invoice_number;
    fields.invoiceNumberNormalized = normalizeInvoiceNumber(edit.invoice_number) || null;
  }
  if (edit.invoice_date !== undefined) fields.invoiceDate = parseInvoiceDate(edit.invoice_date, config.dateOrder);
  if (edit.due_date !== undefined) fields.dueDate = parseInvoiceDate(edit.due_date, config.dateOrder);
  if (edit.currency !== undefined) {
    fields.currency = edit.currency.toUpperCase();
    fields.currencyAssumed = false;
    fields.currencyUnknown = null;
  }
  const amountsTyped = edit.subtotal_minor !== undefined || edit.tax_minor !== undefined || edit.total_minor !== undefined;
  if (amountsTyped) {
    // Typed amounts replace the read ones as a set, so a correction never mixes
    // a typed total with a misread subtotal.
    fields.subtotalMinor = edit.subtotal_minor ?? null;
    fields.taxMinor = edit.tax_minor ?? null;
    fields.totalMinor = edit.total_minor ?? null;
    fields.amountsWritten = null;
    fields.amountProblems = [];
    fields.lines = [];
    fields.amountsSource = 'human';
  }
  if (edit.mr_reference !== undefined) {
    const found = findMrReferences(edit.mr_reference);
    fields.mrReferences = found.length > 0 ? found : [edit.mr_reference.trim().toUpperCase()];
  }
  return fields;
}

/** Which vendor this invoice is from, from the two signals (design §7). */
export function resolveVendor(facts: InvoiceFacts): { vendor: VendorRef | null; check: CheckResult } {
  if (facts.vendorChosen) {
    return { vendor: facts.vendorChosen, check: { key: 'vendor_known', result: 'pass', detail: { via: 'human', vendor_id: facts.vendorChosen.id } } };
  }
  const { vendorByEmail: byEmail, vendorByName: byName } = facts;
  if (byEmail && byName && byEmail.id !== byName.id) {
    return {
      vendor: null,
      check: {
        key: 'vendor_known',
        result: 'fail',
        reason: 'vendor_conflict',
        detail: { sender_vendor: byEmail.name, named_vendor: byName.name },
      },
    };
  }
  const vendor = byEmail ?? byName;
  if (!vendor) return { vendor: null, check: { key: 'vendor_known', result: 'fail', reason: 'unknown_vendor' } };
  const via = byEmail && byName ? 'email_and_name' : byEmail ? 'email' : 'name';
  return { vendor, check: { key: 'vendor_known', result: 'pass', detail: { via, vendor_id: vendor.id } } };
}

function arithmetic(fields: InvoiceFields): CheckResult {
  const { subtotalMinor: subtotal, taxMinor: tax, totalMinor: total } = fields;
  if (total === null) return { key: 'arithmetic', result: 'skip', detail: { why: 'no total' } };
  const problems: string[] = [];
  const skipped: string[] = [];
  if (total <= 0) problems.push('total must be more than 0');
  if (subtotal !== null && tax !== null && subtotal + tax !== total) {
    problems.push(`subtotal ${subtotal} + tax ${tax} = ${subtotal + tax}, not total ${total}`);
  }
  if (subtotal !== null && tax === null && subtotal !== total) {
    problems.push(`subtotal ${subtotal} without tax is not total ${total}`);
  }
  if (fields.lines.length > 0) {
    if (fields.lines.every((line) => line.amountMinor !== null)) {
      const sum = fields.lines.reduce((acc, line) => acc + line.amountMinor!, 0);
      const expected = subtotal ?? total;
      if (sum !== expected) problems.push(`lines add up to ${sum}, not ${subtotal !== null ? 'subtotal' : 'total'} ${expected}`);
    } else {
      skipped.push('line sum (a line has no amount)');
    }
    fields.lines.forEach((line, index) => {
      if (line.quantity === null || line.unitPriceMinor === null || line.amountMinor === null) return;
      const matches = lineProductMatches(line.quantity, line.unitPriceMinor, line.amountMinor);
      if (matches === false) problems.push(`line ${index + 1}: ${line.quantity} x ${line.unitPriceMinor} is not ${line.amountMinor}`);
    });
  }
  if (problems.length > 0) return { key: 'arithmetic', result: 'fail', reason: 'arithmetic_mismatch', detail: { problems } };
  return { key: 'arithmetic', result: 'pass', ...(skipped.length > 0 ? { detail: { skipped } } : {}) };
}

function amountsInText(fields: InvoiceFields, sourceText: string, format: S2Config['numberFormat']): CheckResult {
  if (fields.amountsSource === 'human' || fields.amountsWritten === null) {
    return { key: 'amounts_in_text', result: 'skip', detail: { why: 'amounts typed by a person' } };
  }
  // Whole numbers only: "50.00" is not written in "450.00" (a total with its first digits cut off).
  const missing = (['total', 'subtotal', 'tax'] as const).filter((field) => {
    const written = fields.amountsWritten![field];
    return written !== null && !containsWrittenAmount(sourceText, written, format);
  });
  if (fields.amountsWritten.total === null) return { key: 'amounts_in_text', result: 'skip', detail: { why: 'no total' } };
  if (missing.length > 0) {
    return {
      key: 'amounts_in_text',
      result: 'fail',
      reason: 'amount_not_in_text',
      detail: { missing: missing.map((field) => ({ field, written: fields.amountsWritten![field] })) },
    };
  }
  return { key: 'amounts_in_text', result: 'pass' };
}

export type EvaluationInput = {
  textStatus: TextStatus;
  sourceText: string;
  extractionValid: boolean;
  fields: InvoiceFields | null;
  facts: InvoiceFacts | null;
  config: S2Config;
};

export type Evaluation = { results: CheckResult[]; vendor: VendorRef | null };

/**
 * Runs the checks in table order. Checks 1–2 stop the rest when they fail;
 * every other check runs, so a person sees all problems at once.
 */
export function evaluateChecks(input: EvaluationInput): Evaluation {
  const results: CheckResult[] = [];
  const stop = (from: number): Evaluation => {
    for (const key of CHECK_KEYS.slice(from)) results.push({ key, result: 'skip', detail: { why: 'stopped earlier' } });
    return { results, vendor: null };
  };

  if (input.textStatus !== 'ok') {
    results.push({ key: 'text_readable', result: 'fail', reason: 'unreadable', detail: { text_status: input.textStatus } });
    return stop(1);
  }
  results.push({ key: 'text_readable', result: 'pass' });

  if (!input.extractionValid || input.fields === null || input.facts === null) {
    results.push({ key: 'extraction_valid', result: 'fail', reason: 'extraction_failed' });
    return stop(2);
  }
  results.push({ key: 'extraction_valid', result: 'pass' });

  const { fields, facts, config } = input;

  if (fields.documentType !== 'invoice' || fields.negative) {
    results.push({
      key: 'is_invoice',
      result: 'fail',
      reason: 'not_an_invoice',
      detail: { document_type: fields.documentType, negative_amount: fields.negative },
    });
  } else {
    results.push({ key: 'is_invoice', result: 'pass' });
  }

  const missing: string[] = [];
  if (!fields.vendorNameRaw && !facts.vendorChosen && !facts.vendorByEmail) missing.push('vendor_name');
  if (!fields.invoiceNumberNormalized) missing.push('invoice_number');
  if (!fields.invoiceDate) missing.push('invoice_date');
  if (fields.totalMinor === null) missing.push('total');
  results.push(
    missing.length > 0
      ? {
          key: 'required_fields',
          result: 'fail',
          reason: 'missing_fields',
          detail: { missing, unreadable_amounts: fields.amountProblems.filter((p) => p.reason !== 'negative') },
        }
      : { key: 'required_fields', result: 'pass' },
  );

  results.push(amountsInText(fields, input.sourceText, config.numberFormat));
  results.push(arithmetic(fields));

  if (fields.currency === null) {
    results.push({ key: 'currency', result: 'fail', reason: 'currency_mismatch', detail: { written: fields.currencyUnknown } });
  } else if (fields.currency !== config.currency) {
    results.push({ key: 'currency', result: 'fail', reason: 'currency_mismatch', detail: { invoice: fields.currency, tenant: config.currency } });
  } else {
    results.push({ key: 'currency', result: 'pass', ...(fields.currencyAssumed ? { detail: { assumed: true } } : {}) });
  }

  if (fields.invoiceDate === null) {
    results.push({ key: 'dates', result: 'skip', detail: { why: 'no invoice date' } });
  } else {
    const problems: string[] = [];
    if (fields.invoiceDate > addDays(facts.today, 1)) problems.push(`invoice date ${fields.invoiceDate} is in the future`);
    if (facts.requestOpenedDate && fields.invoiceDate < facts.requestOpenedDate) {
      problems.push(`invoice date ${fields.invoiceDate} is before the request was opened (${facts.requestOpenedDate})`);
    }
    results.push(
      problems.length > 0
        ? { key: 'dates', result: 'fail', reason: 'date_conflict', detail: { problems } }
        : { key: 'dates', result: 'pass' },
    );
  }

  const vendor = resolveVendor(facts);
  results.push(vendor.check);

  // "Same total within the window" only counts when the MR cannot protect the
  // payment (owner's decision, 19 November 2026, after the first S2 wave held
  // legitimate flat-rate jobs). With exactly one MR naming a completed work
  // order of this vendor that has no invoice yet, a second invoice for that
  // same work order is already refused by the one-invoice-per-work-order guard,
  // so an equal amount on a different work order is not a sign of a duplicate.
  // The same invoice number with a different total always counts.
  const wo0 = fields.mrReferences.length === 1 ? facts.workOrder : null;
  const assignee0 = wo0?.assignee_ref ? normalizeVendorName(wo0.assignee_ref) : '';
  const mrProtects =
    wo0 !== null &&
    wo0.work_order_status === 'completed' &&
    wo0.assignee_type === 'vendor' &&
    vendor.vendor !== null &&
    vendor.vendor.names.includes(assignee0) &&
    facts.workOrderHeldBy === null;
  const sameTotal = mrProtects ? [] : facts.sameTotalNearDate;
  const likeThis = [...new Set([...facts.sameNumberOtherTotal, ...sameTotal])];
  if (facts.sameChecksumOf || facts.exactDuplicateOf) {
    results.push({
      key: 'not_duplicate',
      result: 'fail',
      reason: 'possible_duplicate',
      detail: { exact: true, original: facts.sameChecksumOf ?? facts.exactDuplicateOf },
    });
  } else if (likeThis.length > 0) {
    results.push({
      key: 'not_duplicate',
      result: 'fail',
      reason: 'possible_duplicate',
      detail: {
        exact: false,
        same_number_other_total: facts.sameNumberOtherTotal,
        same_total_near_date: sameTotal,
      },
    });
  } else {
    results.push({
      key: 'not_duplicate',
      result: 'pass',
      ...(mrProtects && facts.sameTotalNearDate.length > 0
        ? { detail: { same_total_on_other_work_orders: facts.sameTotalNearDate, why: 'its own MR is a completed work order of this vendor with no invoice yet' } }
        : {}),
    });
  }

  const references = fields.mrReferences;
  if (references.length === 0) {
    results.push({
      key: 'mr_reference',
      result: 'fail',
      reason: 'no_reference',
      ...(fields.modelReferencesIgnored.length > 0 ? { detail: { model_reference_ignored: fields.modelReferencesIgnored } } : {}),
    });
  } else if (references.length > 1) {
    results.push({ key: 'mr_reference', result: 'fail', reason: 'multiple_references', detail: { references } });
  } else {
    results.push({
      key: 'mr_reference',
      result: 'pass',
      detail: {
        reference: references[0],
        ...(fields.modelReferencesIgnored.length > 0 ? { model_reference_ignored: fields.modelReferencesIgnored } : {}),
      },
    });
  }

  const wo = facts.workOrder;
  if (references.length !== 1) {
    for (const key of ['work_order_exists', 'work_order_completed', 'work_order_vendor', 'work_order_free'] as const) {
      results.push({ key, result: 'skip', detail: { why: 'no single MR reference' } });
    }
  } else if (!wo) {
    results.push({ key: 'work_order_exists', result: 'fail', reason: 'reference_not_found', detail: { reference: references[0] } });
    for (const key of ['work_order_completed', 'work_order_vendor', 'work_order_free'] as const) {
      results.push({ key, result: 'skip', detail: { why: 'no work order' } });
    }
  } else {
    results.push({ key: 'work_order_exists', result: 'pass', detail: { work_order_id: wo.work_order_id, reference: wo.reference_code } });
    results.push(
      wo.work_order_status === 'completed'
        ? { key: 'work_order_completed', result: 'pass' }
        : { key: 'work_order_completed', result: 'fail', reason: 'work_not_completed', detail: { status: wo.work_order_status } },
    );
    if (!vendor.vendor) {
      results.push({ key: 'work_order_vendor', result: 'skip', detail: { why: 'vendor not known' } });
    } else {
      const assignee = wo.assignee_ref ? normalizeVendorName(wo.assignee_ref) : '';
      const same = wo.assignee_type === 'vendor' && assignee !== '' && vendor.vendor.names.includes(assignee);
      results.push(
        same
          ? { key: 'work_order_vendor', result: 'pass' }
          : {
              key: 'work_order_vendor',
              result: 'fail',
              reason: 'vendor_mismatch',
              detail: { invoice_vendor: vendor.vendor.name, assignee_type: wo.assignee_type, assignee: wo.assignee_ref },
            },
      );
    }
    results.push(
      facts.workOrderHeldBy
        ? { key: 'work_order_free', result: 'fail', reason: 'already_invoiced', detail: { held_by: facts.workOrderHeldBy } }
        : { key: 'work_order_free', result: 'pass' },
    );
  }

  if (fields.totalMinor === null) {
    results.push({ key: 'threshold', result: 'skip', detail: { why: 'no total' } });
  } else if (fields.totalMinor > config.autoMatchLimitMinor) {
    results.push({
      key: 'threshold',
      result: 'fail',
      reason: 'threshold_exceeded',
      detail: { total_minor: fields.totalMinor, limit_minor: config.autoMatchLimitMinor },
    });
  } else {
    results.push({ key: 'threshold', result: 'pass' });
  }

  return { results, vendor: vendor.vendor };
}

export type GateDecision =
  | { kind: 'match' }
  | { kind: 'duplicate'; of: string; why: 'same_file' | 'same_invoice' }
  | { kind: 'review'; reasons: ReviewReason[]; platformReason: HitlReason };

/**
 * What happens next (design §10). An exact duplicate never needs a person,
 * even when the copy could not be read: the same file is the same invoice.
 */
export function gate(
  results: readonly CheckResult[],
  facts: Pick<InvoiceFacts, 'sameChecksumOf' | 'exactDuplicateOf'> | null,
): GateDecision {
  if (facts?.sameChecksumOf) return { kind: 'duplicate', of: facts.sameChecksumOf, why: 'same_file' };
  if (facts?.exactDuplicateOf) return { kind: 'duplicate', of: facts.exactDuplicateOf, why: 'same_invoice' };
  const reasons = results.filter((r) => r.result === 'fail').map((r) => r.reason!);
  if (reasons.length === 0) return { kind: 'match' };
  const unique = [...new Set(reasons)];
  const platform = unique.map((reason) => PLATFORM_REASON[reason]);
  const platformReason = PLATFORM_PRIORITY.find((candidate) => platform.includes(candidate)) ?? 'rule_conflict';
  return { kind: 'review', reasons: unique, platformReason };
}

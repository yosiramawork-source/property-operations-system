import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseS2Config } from '../config.ts';
import {
  applyHumanEdit,
  evaluateChecks,
  fieldsFromExtraction,
  gate,
  type CheckKey,
  type InvoiceFacts,
  type InvoiceFields,
  type WorkOrderRow,
} from '../checks.ts';
import type { InvoiceExtraction } from '../extraction-schema.ts';

const config = parseS2Config({ inbound_addresses: ['ap@example.com'] });
const BUDI = { id: 's2vnd_budi', name: 'Budi Plumbing Services', names: ['budi plumbing services', 'budi plumbing'] };
const SOURCE = 'Budi Plumbing Services\nInvoice No: INV-1\nDate: Nov 10, 2026\nRef MR-2026-0001\nWork 450.00\nSubtotal 450.00\nGST 45.00\nTotal 495.00';

const extraction: InvoiceExtraction = {
  document_type: 'invoice',
  vendor_name: 'Budi Plumbing Services',
  invoice_number: 'INV-1',
  invoice_date_as_written: 'Nov 10, 2026',
  due_date_as_written: null,
  currency_as_written: null,
  amounts_as_written: { subtotal: '450.00', tax: '45.00', total: '495.00' },
  lines: [{ description: 'Work', quantity: '1', unit_price: '450.00', amount: '450.00' }],
  work_order_references: ['MR-2026-0001'],
  property_reference: null,
  confidence: {},
};

const workOrder: WorkOrderRow = {
  request_id: 's1req_1',
  reference_code: 'MR-2026-0001',
  request_status: 'closed',
  request_opened_at: new Date('2026-11-01T00:00:00Z'),
  property_id: null,
  property_label: 'Harbour View',
  unit_reference: '4B',
  work_order_id: 's1wo_1',
  work_order_status: 'completed',
  assignee_type: 'vendor',
  assignee_ref: 'Budi Plumbing',
  work_order_completed_at: new Date('2026-11-08T00:00:00Z'),
};

function facts(overrides: Partial<InvoiceFacts> = {}): InvoiceFacts {
  return {
    vendorByEmail: null,
    vendorByName: BUDI,
    vendorChosen: null,
    sameChecksumOf: null,
    exactDuplicateOf: null,
    sameNumberOtherTotal: [],
    sameTotalNearDate: [],
    workOrder,
    workOrderHeldBy: null,
    requestOpenedDate: '2026-11-01',
    today: '2026-11-19',
    ...overrides,
  };
}

function fields(overrides: Partial<InvoiceExtraction> = {}): InvoiceFields {
  return fieldsFromExtraction({ ...extraction, ...overrides }, SOURCE, config);
}

function failed(f: InvoiceFields, x: InvoiceFacts = facts()): Partial<Record<CheckKey, string>> {
  const evaluation = evaluateChecks({ textStatus: 'ok', sourceText: SOURCE, extractionValid: true, fields: f, facts: x, config });
  return Object.fromEntries(evaluation.results.filter((r) => r.result === 'fail').map((r) => [r.key, r.reason!]));
}

test('checks: a clean invoice passes all sixteen and the gate matches it', () => {
  const evaluation = evaluateChecks({ textStatus: 'ok', sourceText: SOURCE, extractionValid: true, fields: fields(), facts: facts(), config });
  assert.equal(evaluation.results.length, 16);
  assert.deepEqual(failed(fields()), {});
  assert.deepEqual(gate(evaluation.results, facts()), { kind: 'match' });
  assert.equal(evaluation.vendor?.id, BUDI.id);
});

test('checks: unreadable text or a failed extraction stops the rest', () => {
  const unreadable = evaluateChecks({ textStatus: 'no_text', sourceText: '', extractionValid: false, fields: null, facts: null, config });
  assert.equal(unreadable.results.filter((r) => r.result === 'skip').length, 15);
  assert.deepEqual(gate(unreadable.results, null), { kind: 'review', reasons: ['unreadable'], platformReason: 'low_confidence' });
  const failedExtraction = evaluateChecks({ textStatus: 'ok', sourceText: SOURCE, extractionValid: false, fields: null, facts: null, config });
  assert.deepEqual(gate(failedExtraction.results, null), { kind: 'review', reasons: ['extraction_failed'], platformReason: 'low_confidence' });
});

test('checks: the same file is a duplicate even when it cannot be read', () => {
  const unreadable = evaluateChecks({ textStatus: 'no_text', sourceText: '', extractionValid: false, fields: null, facts: null, config });
  assert.deepEqual(gate(unreadable.results, { sameChecksumOf: 's2inv_1', exactDuplicateOf: null }), { kind: 'duplicate', of: 's2inv_1', why: 'same_file' });
});

test('checks: each rule fails on its own case', () => {
  assert.deepEqual(failed(fields({ document_type: 'quote' })), { is_invoice: 'not_an_invoice' });
  assert.deepEqual(failed(fields({ invoice_number: null })), { required_fields: 'missing_fields' });
  assert.deepEqual(failed(fields({ invoice_date_as_written: 'sometime' })), { required_fields: 'missing_fields' });
  assert.deepEqual(failed(fields({ amounts_as_written: { subtotal: '450.00', tax: '45.00', total: '594.00' } })), {
    amounts_in_text: 'amount_not_in_text',
    arithmetic: 'arithmetic_mismatch',
  });
  assert.deepEqual(failed(fields({ currency_as_written: 'EUR' })), { currency: 'currency_mismatch' });
  assert.deepEqual(failed(fields({ invoice_date_as_written: 'Oct 20, 2026' })), { dates: 'date_conflict' }, 'before the request was opened');
  assert.deepEqual(failed(fields({ invoice_date_as_written: 'Dec 20, 2026' })), { dates: 'date_conflict' }, 'in the future');
  assert.deepEqual(failed(fields(), facts({ vendorByName: null })), { vendor_known: 'unknown_vendor' });
  assert.deepEqual(failed(fields(), facts({ vendorByEmail: { id: 'other', name: 'Spark', names: ['spark'] } })), { vendor_known: 'vendor_conflict' });
  assert.deepEqual(failed(fields(), facts({ sameNumberOtherTotal: ['s2inv_2'] })), { not_duplicate: 'possible_duplicate' });
  assert.deepEqual(failed(fields({ work_order_references: [] }), facts()), {}, 'the model listing no MR does not matter: the text has one');
  assert.deepEqual(failed(fieldsFromExtraction(extraction, 'no reference here 495.00 450.00 45.00', config), facts({ workOrder: null })), {
    mr_reference: 'no_reference',
  });
  assert.deepEqual(failed(fieldsFromExtraction(extraction, 'MR-2026-0001 and MR-2026-0002', config), facts()), { mr_reference: 'multiple_references' });
  assert.deepEqual(failed(fields(), facts({ workOrder: null, requestOpenedDate: null })), { work_order_exists: 'reference_not_found' });
  assert.deepEqual(failed(fields(), facts({ workOrder: { ...workOrder, work_order_status: 'in_progress' } })), { work_order_completed: 'work_not_completed' });
  assert.deepEqual(failed(fields(), facts({ workOrder: { ...workOrder, assignee_ref: 'Spark Electrical' } })), { work_order_vendor: 'vendor_mismatch' });
  assert.deepEqual(failed(fields(), facts({ workOrder: { ...workOrder, assignee_type: 'technician' } })), { work_order_vendor: 'vendor_mismatch' });
  assert.deepEqual(failed(fields(), facts({ workOrderHeldBy: 's2inv_0' })), { work_order_free: 'already_invoiced' });
});

test('checks: a total with its first digits cut off is not "written" and goes to a person', () => {
  // Only a total is printed, so the arithmetic check has nothing to compare it
  // with: amounts_in_text is the only check that can notice the misreading.
  const totalOnly = (total: string) => `Budi Plumbing Services\nInvoice No: INV-1\nDate: Nov 10, 2026\nRef MR-2026-0001\nTotal: ${total}`;
  const run = (printed: string, read: string) => {
    const source = totalOnly(printed);
    const f = fieldsFromExtraction({ ...extraction, amounts_as_written: { subtotal: null, tax: null, total: read }, lines: [] }, source, config);
    return evaluateChecks({ textStatus: 'ok', sourceText: source, extractionValid: true, fields: f, facts: facts(), config }).results;
  };
  const failures = (results: ReturnType<typeof run>) =>
    Object.fromEntries(results.filter((r) => r.result === 'fail').map((r) => [r.key, r.reason!]));

  const correct = run('450.00', '450.00');
  assert.deepEqual(failures(correct), {}, 'the same invoice read correctly matches');
  assert.equal(correct.find((r) => r.key === 'arithmetic')!.result, 'pass');

  const cut = run('450.00', '50.00');
  assert.deepEqual(failures(cut), { amounts_in_text: 'amount_not_in_text' }, 'no other check notices 50.00 instead of 450.00');
  assert.deepEqual(gate(cut, facts()), { kind: 'review', reasons: ['amount_not_in_text'], platformReason: 'rule_conflict' });

  // The harmful version: 1,450.00 is above the auto-match limit (1,000.00) and
  // needs a person; read as 450.00 it would fall under the limit and match.
  const underLimit = run('1,450.00', '450.00');
  assert.equal(underLimit.find((r) => r.key === 'threshold')!.result, 'pass');
  assert.deepEqual(failures(underLimit), { amounts_in_text: 'amount_not_in_text' });
});

test('checks: an equal total counts only when the MR cannot protect the payment', () => {
  // A flat-rate job billed twice on two valid work orders: not a duplicate.
  assert.deepEqual(failed(fields(), facts({ sameTotalNearDate: ['s2inv_2'] })), {});
  // No MR, an unknown MR, a work order not finished, another vendor's, or one already invoiced: it counts.
  const noMr = fieldsFromExtraction(extraction, 'no reference here 495.00 450.00 45.00', config);
  assert.equal(failed(noMr, facts({ workOrder: null, sameTotalNearDate: ['s2inv_2'] })).not_duplicate, 'possible_duplicate');
  assert.equal(failed(fields(), facts({ workOrder: null, requestOpenedDate: null, sameTotalNearDate: ['s2inv_2'] })).not_duplicate, 'possible_duplicate');
  assert.equal(failed(fields(), facts({ workOrder: { ...workOrder, work_order_status: 'assigned' }, sameTotalNearDate: ['s2inv_2'] })).not_duplicate, 'possible_duplicate');
  assert.equal(failed(fields(), facts({ workOrder: { ...workOrder, assignee_ref: 'Spark Electrical' }, sameTotalNearDate: ['s2inv_2'] })).not_duplicate, 'possible_duplicate');
  assert.equal(failed(fields(), facts({ workOrderHeldBy: 's2inv_0', sameTotalNearDate: ['s2inv_2'] })).not_duplicate, 'possible_duplicate');
});

test('checks: arithmetic is exact, a line without an amount is skipped, not failed', () => {
  const lineOff = fields({ lines: [{ description: 'Work', quantity: '1', unit_price: '450.00', amount: '449.00' }] });
  assert.deepEqual(failed(lineOff).arithmetic, 'arithmetic_mismatch');
  const noLineAmount = fields({ lines: [{ description: 'Work', quantity: null, unit_price: null, amount: null }] });
  assert.equal(failed(noLineAmount).arithmetic, undefined);
});

test('checks: the threshold is inclusive', () => {
  const at = parseS2Config({ inbound_addresses: ['ap@example.com'], auto_match_limit_minor: 49_500 });
  const below = parseS2Config({ inbound_addresses: ['ap@example.com'], auto_match_limit_minor: 49_499 });
  const run = (c: typeof config) =>
    evaluateChecks({ textStatus: 'ok', sourceText: SOURCE, extractionValid: true, fields: fields(), facts: facts(), config: c }).results.find((r) => r.key === 'threshold')!.result;
  assert.equal(run(at), 'pass');
  assert.equal(run(below), 'fail');
});

test('gate: an exact duplicate wins; otherwise the platform reason follows the priority', () => {
  const results = evaluateChecks({ textStatus: 'ok', sourceText: SOURCE, extractionValid: true, fields: fields(), facts: facts({ vendorByName: null, workOrderHeldBy: 'x' }), config }).results;
  assert.deepEqual(gate(results, { sameChecksumOf: null, exactDuplicateOf: 's2inv_9' }), { kind: 'duplicate', of: 's2inv_9', why: 'same_invoice' });
  const decision = gate(results, null);
  assert.equal(decision.kind, 'review');
  assert.equal(decision.kind === 'review' && decision.platformReason, 'possible_duplicate');
});

test('a correction: typed amounts replace the read ones as a set and skip the "written" check', () => {
  const edited = applyHumanEdit(fields({ amounts_as_written: { subtotal: '450.00', tax: '45.00', total: '594.00' } }), { total_minor: 49_500, subtotal_minor: 45_000, tax_minor: 4_500 }, config);
  assert.equal(edited.amountsSource, 'human');
  assert.deepEqual(failed(edited), {});
  const typedMr = applyHumanEdit(fields(), { mr_reference: 'mr 2026 0007' }, config);
  assert.deepEqual(typedMr.mrReferences, ['MR-2026-0007']);
});

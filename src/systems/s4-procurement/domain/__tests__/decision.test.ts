import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageDecisionSchema, decisionShapeProblem } from '../decision.ts';

const shape = (input: unknown) => {
  const parsed = MessageDecisionSchema.safeParse(input);
  if (!parsed.success) return `invalid: ${parsed.error.issues[0]!.message}`;
  return decisionShapeProblem(parsed.data);
};

test('decision shape: approve carries nothing, edit carries a correction, reject carries one of five reasons (design §9)', () => {
  assert.equal(shape({ decision: 'approve' }), null);
  assert.match(shape({ decision: 'approve', payload: { total_minor: 100 } })!, /an edit, not an approval/);
  assert.match(shape({ decision: 'edit', payload: {} })!, /at least one correction/);
  assert.equal(shape({ decision: 'edit', payload: { total_minor: 61_000, tax_status: 'excluded' } }), null);
  assert.equal(shape({ decision: 'edit', payload: { rfq_vendor_id: 's4rv_1' } }), null);
  assert.match(shape({ decision: 'edit', payload: { total_minor: 100, reason_code: 'late_quote' } })!, /only a rejection/);
  assert.match(shape({ decision: 'reject', payload: {} })!, /needs a reason_code/);
  for (const reason of ['vendor_declined', 'vendor_question', 'po_answer', 'late_quote', 'not_related']) {
    assert.equal(shape({ decision: 'reject', payload: { reason_code: reason } }), null, reason);
  }
  assert.equal(shape({ decision: 'reject', payload: { reason_code: 'vendor_declined', rfq_vendor_id: 's4rv_1' } }), null);
  assert.match(shape({ decision: 'reject', payload: { reason_code: 'late_quote', total_minor: 100 } })!, /carries no corrections/);
  assert.match(shape({ decision: 'reject', payload: { reason_code: 'spam' } })!, /^invalid/);
  assert.match(shape({ decision: 'edit', payload: { total_minor: -5 } })!, /^invalid/);
  assert.match(shape({ decision: 'edit', payload: { total_minor: 12.5 } })!, /^invalid/);
  assert.match(shape({ decision: 'edit', payload: { valid_until: '31/01/2027' } })!, /^invalid/);
  assert.match(shape({ decision: 'edit', payload: { supplier: 'x' } })!, /^invalid/, 'unknown fields are refused');
});

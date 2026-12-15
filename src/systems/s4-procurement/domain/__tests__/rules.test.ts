import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCodes, invitationCode, poCode, rfqCode, suffixAt } from '../codes.ts';
import {
  assignmentMismatch,
  deadlineProblem,
  poAllowedByS1,
  quoteEligibility,
  reminderAt,
  reminderSkip,
  type ReminderFacts,
  type WorkOrderState,
} from '../eligibility.ts';
import { scopeProblems, tenantDataFindings, vendorAddressProblem } from '../guards.ts';
import { identifyVendor, type InvitationRef } from '../identify.ts';
import { approvalRefusal, clearlyCheapest, labelOf, quoteListVersion, selectionReasonRequired, selectionRefusal, type ComparableQuote } from '../selection.ts';
import { canMoveInvitation, canMoveMessage, canMovePo, canMoveRfq, isActivePo, isPastDeadline } from '../status.ts';
import { formatDeadline, formatMoney, renderTemplate } from '../templates.ts';

test('codes: request, invitation and PO codes, and finding them in text', () => {
  assert.equal(rfqCode(2026, 7), 'RFQ-2026-0007');
  assert.equal(invitationCode('RFQ-2026-0007', 'B'), 'RFQ-2026-0007-B');
  assert.equal(poCode(2026, 3), 'PO-2026-0003');
  assert.equal(suffixAt(2), 'C');
  assert.throws(() => suffixAt(3), /at most three vendors/);
  assert.deepEqual(findCodes('Re: [rfq-2026-7-b] quote, see also RFQ-2026-0007-B and RFQ-2026-0008'), { invitations: ['RFQ-2026-0007-B'], purchaseOrders: [] });
  assert.deepEqual(findCodes('Accepting PO-2026-0003 (po-2026-3) for RFQ-2026-0012-A'), { invitations: ['RFQ-2026-0012-A'], purchaseOrders: ['PO-2026-0003'] });
  assert.deepEqual(findCodes('XPO-2026-0003 and RFQ-2026-0007-D'), { invitations: [], purchaseOrders: [] });
});

test('guards: a scope of work with an email or a phone number is refused; our codes and prices are not phones', () => {
  assert.deepEqual(tenantDataFindings('Call Jane on 0412 345 678 to get in'), ['phone_number']);
  assert.deepEqual(tenantDataFindings('Tenant jane.doe@example.com will let you in'), ['email_address']);
  assert.deepEqual(tenantDataFindings('Phone (02) 9555-0100'), ['phone_number']);
  assert.deepEqual(tenantDataFindings('Ref MR-2026-0042, quote RFQ-2026-0007-B, budget about 1,250.00, unit 12, 600 x 1200 mm'), []);
  assert.deepEqual(scopeProblems('Fix tap'), ['too_short']);
  assert.deepEqual(scopeProblems('Replace the kitchen mixer tap cartridge; leak under the sink.'), []);
  assert.deepEqual(scopeProblems('x'.repeat(4001)), ['too_long']);
  const context = { ownAddresses: ['box@example.com', 'box+procurement@example.com'], invitedAddresses: ['a@vendor.example'] };
  assert.equal(vendorAddressProblem('quotes@vendor.example', context), null);
  assert.equal(vendorAddressProblem('box+invoices@example.com', context), 'own_address');
  assert.equal(vendorAddressProblem('no-reply@vendor.example', context), 'no_reply');
  assert.equal(vendorAddressProblem(' A@Vendor.example ', context), 'duplicate');
  assert.equal(vendorAddressProblem('not an address', context), 'invalid');
});

const wo = (values: Partial<WorkOrderState> = {}): WorkOrderState => ({
  request_status: 'awaiting_assignment',
  work_order_status: 'created',
  assignee_ref: null,
  urgency: 'routine',
  ...values,
});

test('eligibility: only an unassigned, open, non-emergency work order can be sent for quotes (design §2)', () => {
  assert.deepEqual(quoteEligibility(wo()), { ok: true });
  assert.deepEqual(quoteEligibility(wo({ request_status: 'triage_ready' })), { ok: true });
  assert.deepEqual(quoteEligibility(wo({ request_status: 'needs_info' })), { ok: false, reason: 'request_not_waiting' });
  assert.deepEqual(quoteEligibility(wo({ assignee_ref: 'Budi' })), { ok: false, reason: 'already_assigned' });
  assert.deepEqual(quoteEligibility(wo({ urgency: 'emergency' })), { ok: false, reason: 'emergency' });
  assert.deepEqual(quoteEligibility(wo({ work_order_status: 'cancelled' })), { ok: false, reason: 'work_order_closed' });
});

test('eligibility: S1 right before a PO goes out (design §10.4)', () => {
  const names = ['budi plumbing services', 'budi plumbing', 'budi'];
  assert.deepEqual(poAllowedByS1(wo(), names), { ok: true, emergency: false, sameVendorAssigned: false });
  assert.deepEqual(poAllowedByS1(wo({ request_status: 'assigned', assignee_ref: 'Budi Plumbing Pty Ltd' }), names), { ok: true, emergency: false, sameVendorAssigned: true });
  assert.deepEqual(poAllowedByS1(wo({ request_status: 'assigned', assignee_ref: 'Spark Electrical' }), names), { ok: false, reason: 'assigned_elsewhere' });
  assert.deepEqual(poAllowedByS1(wo({ work_order_status: 'completed' }), names), { ok: false, reason: 'work_order_closed' });
  assert.deepEqual(poAllowedByS1(wo({ request_status: 'in_progress' }), names), { ok: false, reason: 'request_not_waiting' });
  assert.deepEqual(poAllowedByS1(null, names), { ok: false, reason: 'work_order_missing' });
  assert.deepEqual(poAllowedByS1(wo({ urgency: 'emergency' }), names), { ok: true, emergency: true, sameVendorAssigned: false }, 'an emergency is shown, not held');
});

test('eligibility: deadline bounds and the reminder moment', () => {
  const bounds = { min: 24, max: 336 };
  assert.equal(deadlineProblem(72, bounds), null);
  assert.equal(deadlineProblem(23, bounds), 'too_short');
  assert.equal(deadlineProblem(337, bounds), 'too_long');
  assert.equal(deadlineProblem(1.5, bounds), 'not_a_whole_number');
  const now = new Date('2026-12-14T00:00:00Z');
  assert.deepEqual(reminderAt(new Date('2026-12-17T00:00:00Z'), 24, now), new Date('2026-12-16T00:00:00Z'));
  assert.equal(reminderAt(new Date('2026-12-15T00:00:00Z'), 24, now), null, 'a 24-hour deadline gets no reminder');
});

test('eligibility: a waking reminder checks conditions 1–6 in order (design §4.1)', () => {
  const deadline = new Date('2026-12-17T00:00:00Z');
  const facts: ReminderFacts = {
    eventDeadlineAt: deadline,
    rfqStatus: 'open',
    rfqDeadlineAt: deadline,
    hasActivePo: false,
    workOrderStillEligible: true,
    invitationStatus: 'sent',
    hasMessage: false,
    alreadyReminded: false,
    now: new Date('2026-12-16T00:00:00Z'),
  };
  assert.equal(reminderSkip(facts), null);
  assert.equal(reminderSkip({ ...facts, rfqDeadlineAt: new Date('2026-12-18T00:00:00Z') }), 'deadline_changed');
  assert.equal(reminderSkip({ ...facts, rfqStatus: 'cancelled' }), 'rfq_not_waiting');
  assert.equal(reminderSkip({ ...facts, hasActivePo: true }), 'rfq_not_waiting');
  assert.equal(reminderSkip({ ...facts, now: new Date('2026-12-17T00:00:01Z') }), 'deadline_passed', 'laptop off past the deadline');
  assert.equal(reminderSkip({ ...facts, workOrderStillEligible: false }), 'work_order_changed');
  assert.equal(reminderSkip({ ...facts, hasMessage: true }), 'already_answered', 'a reply still in review counts');
  assert.equal(reminderSkip({ ...facts, invitationStatus: 'quoted' }), 'already_answered');
  assert.equal(reminderSkip({ ...facts, alreadyReminded: true }), 'already_reminded');
});

test('eligibility: S1 and S4 disagree about the vendor (design §10.7)', () => {
  const now = new Date('2026-12-16T10:00:00Z');
  const base = {
    poStatus: 'accepted',
    poWasSent: true,
    vendorNamesNormalized: ['budi plumbing services', 'budi'],
    replacedBySameVendor: false,
    answeredAt: new Date('2026-12-16T08:00:00Z'),
    handledAt: null,
    workOrder: wo(),
    alertHours: 4,
    now,
  };
  assert.deepEqual(assignmentMismatch(base), { state: 'not_assigned_in_s1', alert: false });
  assert.deepEqual(assignmentMismatch({ ...base, now: new Date('2026-12-16T12:00:00Z') }), { state: 'not_assigned_in_s1', alert: true });
  assert.deepEqual(assignmentMismatch({ ...base, workOrder: wo({ assignee_ref: 'Spark Electrical' }) }), { state: 'different_vendor_in_s1', alert: true });
  assert.equal(assignmentMismatch({ ...base, workOrder: wo({ assignee_ref: 'Budi' }) }), null);
  assert.deepEqual(assignmentMismatch({ ...base, poStatus: 'cancelled', workOrder: wo({ assignee_ref: 'Budi' }) }), { state: 'cancelled_still_assigned', alert: true });
  assert.equal(assignmentMismatch({ ...base, poStatus: 'cancelled', replacedBySameVendor: true, workOrder: wo({ assignee_ref: 'Budi' }) }), null);
  assert.equal(assignmentMismatch({ ...base, handledAt: now }), null, 'staff recorded it as handled');
  assert.equal(assignmentMismatch({ ...base, workOrder: wo({ work_order_status: 'completed' }) }), null);
});

const A: InvitationRef = { id: 'inv_a', code: 'RFQ-2026-0007-A', vendorEmail: 'a@vendor.example', rfqStatus: 'open' };
const B: InvitationRef = { id: 'inv_b', code: 'RFQ-2026-0007-B', vendorEmail: 'b@vendor.example', rfqStatus: 'open' };
const empty = { threadInvitations: [], codeInvitations: [], unknownCodes: [], addressInvitations: [] };

test('identify: every row of the design §5.2 table', () => {
  // Row 1: thread X, code X or none, same address -> known.
  assert.deepEqual(identifyVendor({ ...empty, fromAddress: 'A@vendor.example', threadInvitations: [A] }), { result: 'known', invitation: A, source: 'thread' });
  assert.deepEqual(identifyVendor({ ...empty, fromAddress: 'a@vendor.example', threadInvitations: [A, A], codeInvitations: [A] }), { result: 'known', invitation: A, source: 'thread' });
  // Row 2: no thread, exactly one code X, same address -> known.
  assert.deepEqual(identifyVendor({ ...empty, fromAddress: 'a@vendor.example', codeInvitations: [A] }), { result: 'known', invitation: A, source: 'code' });
  // Row 3: thread or code X, other address -> sender_mismatch, X proposed.
  const viaThread = identifyVendor({ ...empty, fromAddress: 'b@vendor.example', threadInvitations: [A] });
  assert.equal(viaThread.result === 'review' && viaThread.reason, 'sender_mismatch');
  assert.equal(viaThread.result === 'review' && viaThread.proposed?.id, 'inv_a');
  const viaCode = identifyVendor({ ...empty, fromAddress: 'b@vendor.example', codeInvitations: [A] });
  assert.equal(viaCode.result === 'review' && viaCode.reason, 'sender_mismatch', 'vendor B writes A\'s code: never recorded as A');
  // Row 4: thread X, code Y -> reference_conflict.
  const conflict = identifyVendor({ ...empty, fromAddress: 'a@vendor.example', threadInvitations: [A], codeInvitations: [B] });
  assert.equal(conflict.result === 'review' && conflict.reason, 'reference_conflict');
  // Row 5: no thread, several codes -> reference_conflict.
  const several = identifyVendor({ ...empty, fromAddress: 'a@vendor.example', codeInvitations: [A, B] });
  assert.equal(several.result === 'review' && several.reason, 'reference_conflict');
  // Row 6: no clue, address of an invitation in an open request -> address_only, proposed.
  const byAddress = identifyVendor({ ...empty, fromAddress: 'a@vendor.example', addressInvitations: [A] });
  assert.deepEqual(byAddress, { result: 'review', reason: 'address_only', proposed: A, source: 'address', candidates: ['RFQ-2026-0007-A'] });
  const twoRequests = identifyVendor({ ...empty, fromAddress: 'a@vendor.example', addressInvitations: [A, { ...A, id: 'inv_a2', code: 'RFQ-2026-0009-A' }] });
  assert.equal(twoRequests.result === 'review' && twoRequests.proposed, null, 'two open requests for one vendor: nothing proposed');
  const closed = identifyVendor({ ...empty, fromAddress: 'a@vendor.example', addressInvitations: [{ ...A, rfqStatus: 'completed' }] });
  assert.equal(closed.result === 'review' && closed.reason, 'unknown_sender');
  // Row 7: nothing -> unknown_sender.
  assert.deepEqual(identifyVendor({ ...empty, fromAddress: 'x@elsewhere.example' }), { result: 'review', reason: 'unknown_sender', proposed: null, source: null, candidates: [] });
});

const quote = (id: string, totalMinor: number, values: Partial<ComparableQuote> = {}): ComparableQuote => ({
  quoteId: id,
  invitationId: `inv_${id}`,
  totalMinor,
  taxStatus: 'included',
  isConditional: false,
  validUntil: null,
  ...values,
});

test('selection: "clearly cheapest" only with two comparable, firm quotes and one lowest (design §10.1)', () => {
  assert.deepEqual(clearlyCheapest([quote('a', 45000), quote('b', 52000)]), { quoteId: 'a' });
  assert.deepEqual(clearlyCheapest([quote('a', 45000)]), { quoteId: null, reasons: ['fewer_than_two'] });
  assert.deepEqual(clearlyCheapest([quote('a', 45000), quote('b', 52000, { taxStatus: 'not_stated' })]), { quoteId: null, reasons: ['tax_not_comparable'] });
  assert.deepEqual(clearlyCheapest([quote('a', 45000, { isConditional: true }), quote('b', 52000)]), { quoteId: null, reasons: ['conditional'] });
  assert.deepEqual(clearlyCheapest([quote('a', 45000), quote('b', 45000)]), { quoteId: null, reasons: ['tie'] });
});

test('selection: when a written reason is required (design §10.2)', () => {
  const a = quote('a', 45000);
  const b = quote('b', 52000);
  const base = { activeQuotes: [a, b], today: '2026-12-16', vendorToldClosed: false };
  assert.deepEqual(selectionReasonRequired({ ...base, chosen: a, amountMinor: 45000 }), []);
  assert.deepEqual(selectionReasonRequired({ ...base, chosen: b, amountMinor: 52000 }), ['not_clearly_cheapest']);
  assert.deepEqual(selectionReasonRequired({ ...base, chosen: a, amountMinor: 49500 }), ['amount_differs']);
  assert.deepEqual(selectionReasonRequired({ ...base, activeQuotes: [a], chosen: a, amountMinor: 45000 }), ['no_clearly_cheapest', 'fewer_than_two_quotes']);
  assert.deepEqual(selectionReasonRequired({ ...base, chosen: { ...a, validUntil: '2026-12-15' }, activeQuotes: [{ ...a, validUntil: '2026-12-15' }, b], amountMinor: 45000 }), ['expired']);
  assert.deepEqual(selectionReasonRequired({ ...base, chosen: a, amountMinor: 45000, vendorToldClosed: true }), ['vendor_told_closed']);
  assert.notEqual(quoteListVersion([{ quoteId: 'a', status: 'active' }]), quoteListVersion([{ quoteId: 'a', status: 'superseded' }]));
  assert.equal(quoteListVersion([{ quoteId: 'b', status: 'active' }, { quoteId: 'a', status: 'active' }]), quoteListVersion([{ quoteId: 'a', status: 'active' }, { quoteId: 'b', status: 'active' }]));
});

test('selection: the approval matrix — every role, below, at and above the limit, same and other person, bootstrap (design §10.3)', () => {
  const limit = 100000;
  const selector = { tokenId: 'tok_sari', label: 'Sari' };
  const sari = { tokenId: 'tok_sari', actorId: 'Sari (tok_sari)', role: 'coordinator' as const, label: 'Sari' };
  const rudiAdmin = { tokenId: 'tok_rudi', actorId: 'Rudi (tok_rudi)', role: 'admin' as const, label: 'Rudi' };
  const sariAdmin = { tokenId: 'tok_sari2', actorId: 'Sari (tok_sari2)', role: 'admin' as const, label: 'Sari' };
  const pm = { tokenId: 'tok_pm', actorId: 'Pat (tok_pm)', role: 'property_manager' as const, label: 'Pat' };
  const bootstrap = { tokenId: 'env', actorId: 'bootstrap', role: 'admin' as const, label: 'bootstrap' };
  for (const amountMinor of [99999, 100000]) {
    assert.equal(approvalRefusal({ amountMinor, limitMinor: limit, approver: sari, selector }), null, `coordinator, the selector, at ${amountMinor}`);
    assert.equal(approvalRefusal({ amountMinor, limitMinor: limit, approver: rudiAdmin, selector }), null);
  }
  assert.equal(approvalRefusal({ amountMinor: 100001, limitMinor: limit, approver: sari, selector }), 'above_limit_needs_admin');
  assert.equal(approvalRefusal({ amountMinor: 100001, limitMinor: limit, approver: rudiAdmin, selector }), null);
  assert.equal(approvalRefusal({ amountMinor: 100001, limitMinor: limit, approver: { ...rudiAdmin, tokenId: 'tok_sari' }, selector }), 'above_limit_needs_second_person');
  assert.equal(approvalRefusal({ amountMinor: 100001, limitMinor: limit, approver: sariAdmin, selector }), 'above_limit_needs_second_person', 'a second token with the same label is the same person');
  assert.equal(approvalRefusal({ amountMinor: 5000, limitMinor: limit, approver: pm, selector }), 'role_cannot_approve');
  assert.equal(approvalRefusal({ amountMinor: 5000, limitMinor: limit, approver: bootstrap, selector }), 'bootstrap_token');
  assert.equal(selectionRefusal({ tokenId: 'env', actorId: 'bootstrap', role: 'admin' }), 'bootstrap_token');
  assert.equal(selectionRefusal({ tokenId: 'tok_pm', actorId: 'Pat (tok_pm)', role: 'property_manager' }), 'role_cannot_select');
  assert.equal(selectionRefusal({ tokenId: 'tok_sari', actorId: 'Sari (tok_sari)', role: 'coordinator' }), null);
  assert.equal(labelOf('Sari Dewi (tok_01J)'), 'Sari Dewi');
});

test('status: only the moves of design §1 are allowed', () => {
  assert.ok(canMoveRfq('draft', 'open') && canMoveRfq('open', 'completed') && canMoveRfq('completed', 'open'));
  assert.ok(!canMoveRfq('cancelled', 'open') && !canMoveRfq('draft', 'completed'));
  assert.ok(canMoveInvitation('draft', 'undeliverable') && canMoveInvitation('quoted', 'declined') && canMoveInvitation('declined', 'quoted'));
  assert.ok(!canMoveInvitation('undeliverable', 'sent') && !canMoveInvitation('draft', 'quoted'));
  // A bounce comes after `sent`, and a vendor may still answer (ADR-0019).
  assert.ok(canMoveInvitation('sent', 'undeliverable') && canMoveInvitation('undeliverable', 'quoted') && canMoveInvitation('undeliverable', 'declined'));
  assert.ok(!canMoveInvitation('quoted', 'undeliverable'), 'a vendor who answered is reachable');
  assert.ok(canMoveMessage('needs_review', 'recorded') && !canMoveMessage('recorded', 'needs_review') && !canMoveMessage('dismissed', 'recorded'));
  assert.ok(canMovePo('pending_approval', 'approved') && canMovePo('accepted', 'cancelled') && canMovePo('sent', 'refused'));
  assert.ok(!canMovePo('refused', 'accepted') && !canMovePo('pending_approval', 'sent') && !canMovePo('cancelled', 'approved'));
  assert.ok(isActivePo('accepted') && !isActivePo('refused'));
  const now = new Date('2026-12-17T00:00:00Z');
  assert.equal(isPastDeadline({ status: 'open', deadline_at: new Date('2026-12-16T23:59:59Z') }, now), true);
  assert.equal(isPastDeadline({ status: 'completed', deadline_at: new Date('2026-12-16T00:00:00Z') }, now), false);
});

const office = { name: 'Harbour Property Office', phone: '+1 555 0100', email: 'office@example.com' };
const property = { label: 'Harbour View Apartments', address_line1: '12 Harbour Street', city: 'Sydney', unit_reference: '4B' };

test('templates: the invitation has the code, scope, place without unit, zoned deadline, and "not an order"', () => {
  const { subject, text } = renderTemplate(
    {
      key: 'rfq_invite',
      code: 'RFQ-2026-0007-B',
      scope: 'Replace the kitchen mixer tap cartridge.',
      property,
      deadlineAt: new Date('2026-12-18T06:00:00Z'),
      timeZone: 'Australia/Sydney',
      replyAddress: 'box+procurement@example.com',
      office,
    },
    'en',
  );
  assert.equal(subject, '[RFQ-2026-0007-B] Request for quote');
  assert.match(text, /Location: Harbour View Apartments, 12 Harbour Street, Sydney/);
  assert.doesNotMatch(text, /4B/, 'never the unit in a request for quotes');
  assert.match(text, /Quote deadline: 18 Dec 2026, 17:00 \(Australia\/Sydney\)/);
  assert.match(text, /not an order/);
  assert.match(text, /box\+procurement@example\.com/);
  assert.match(text, /Office contact: Harbour Property Office, \+1 555 0100/);
  const id = renderTemplate({ key: 'rfq_reminder', code: 'RFQ-2026-0007-B', deadlineAt: new Date('2026-12-18T06:00:00Z'), timeZone: 'Asia/Jakarta', replyAddress: 'r@x.example', office }, 'id');
  assert.equal(id.subject, '[RFQ-2026-0007-B] Pengingat batas penawaran');
  assert.match(id.text, /18 Des 2026, 13:00 \(Asia\/Jakarta\)/);
  assert.match(id.text, /Abaikan email ini/);
});

test('templates: the purchase order has the PO and MR numbers, the unit, the final amount, and asks for an answer', () => {
  const { subject, text } = renderTemplate(
    {
      key: 'po_issue',
      poCode: 'PO-2026-0003',
      code: 'RFQ-2026-0007-B',
      requestReference: 'MR-2026-0042',
      scope: 'Replace the kitchen mixer tap cartridge.',
      property,
      amountMinor: 125000,
      currency: 'USD',
      taxBasis: 'included',
      startDate: '2026-12-21',
      replyAddress: 'box+procurement@example.com',
      office,
    },
    'en',
  );
  assert.equal(subject, '[PO-2026-0003] Purchase order');
  assert.match(text, /Harbour View Apartments, unit 4B, 12 Harbour Street, Sydney/);
  assert.match(text, /Amount: USD 1,250\.00, including tax/);
  assert.match(text, /Agreed start date: 21 Dec 2026/);
  assert.match(text, /accept or decline/);
  assert.match(text, /write MR-2026-0042 and PO-2026-0003 on your invoice/);
  assert.match(text, /One PO number means one order/);
  assert.match(renderTemplate({ key: 'po_cancel', poCode: 'PO-2026-0003', code: 'RFQ-2026-0007-B', replyAddress: 'r@x.example', office }, 'en').text, /cancelled\. Please do not carry out this work/);
  const closed = renderTemplate({ key: 'rfq_closed', code: 'RFQ-2026-0007-A', replyAddress: 'r@x.example', office }, 'en');
  assert.doesNotMatch(closed.text, /PO-|price|cheaper|selected/i, 'no reason, no other vendor');
  assert.equal(formatMoney(5, 'USD'), 'USD 0.05');
  assert.equal(formatMoney(1250000, 'JPY'), 'JPY 1,250,000');
  assert.equal(formatDeadline(new Date('2026-12-31T13:30:00Z'), 'UTC'), '31 Dec 2026, 13:30 (UTC)');
});

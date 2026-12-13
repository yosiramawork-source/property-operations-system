/**
 * When S1's state allows S4 to act (design §2, §4.1, §10.4, §10.7). Pure: the
 * caller reads S1 through the contract view and passes the row in; S4 never
 * trusts a state it read earlier (rules §5.2, §6.2).
 */
import { normalizeVendorName } from '../../../shared/vendor-name.ts';

/** The part of s1_work_order_lookup_v2 these rules read. */
export type WorkOrderState = {
  request_status: string;
  work_order_status: string;
  assignee_ref: string | null;
  urgency: string;
};

const WAITING = ['triage_ready', 'awaiting_assignment'];
const CLOSED_WORK = ['completed', 'cancelled'];

export type EligibilityReason = 'request_not_waiting' | 'already_assigned' | 'work_order_closed' | 'emergency';

/**
 * Whether a work order can be sent for quotes (design §2). An emergency is
 * listed but has no button: staff assign a vendor directly in S1 (rules §5.5).
 */
export function quoteEligibility(state: WorkOrderState): { ok: true } | { ok: false; reason: EligibilityReason } {
  if (CLOSED_WORK.includes(state.work_order_status)) return { ok: false, reason: 'work_order_closed' };
  if (!WAITING.includes(state.request_status)) return { ok: false, reason: 'request_not_waiting' };
  if ((state.assignee_ref ?? '').trim() !== '') return { ok: false, reason: 'already_assigned' };
  if (state.urgency === 'emergency') return { ok: false, reason: 'emergency' };
  return { ok: true };
}

export type PoStateReason = 'work_order_missing' | 'work_order_closed' | 'assigned_elsewhere' | 'request_not_waiting';

/**
 * Whether S1 still allows the purchase order to go out (design §10.4): the
 * request is still waiting for a vendor, or staff already assigned the same
 * vendor in S1; and the work order is not completed or cancelled. An urgency
 * raised to emergency does not hold the order; it is only shown.
 */
export function poAllowedByS1(
  state: WorkOrderState | null,
  vendorNamesNormalized: readonly string[],
): { ok: true; emergency: boolean; sameVendorAssigned: boolean } | { ok: false; reason: PoStateReason } {
  if (!state) return { ok: false, reason: 'work_order_missing' };
  if (CLOSED_WORK.includes(state.work_order_status)) return { ok: false, reason: 'work_order_closed' };
  const assignee = (state.assignee_ref ?? '').trim();
  const emergency = state.urgency === 'emergency';
  if (assignee !== '') {
    const same = vendorNamesNormalized.includes(normalizeVendorName(assignee));
    if (!same) return { ok: false, reason: 'assigned_elsewhere' };
    if (WAITING.includes(state.request_status) || state.request_status === 'assigned') return { ok: true, emergency, sameVendorAssigned: true };
    return { ok: false, reason: 'request_not_waiting' };
  }
  if (!WAITING.includes(state.request_status)) return { ok: false, reason: 'request_not_waiting' };
  return { ok: true, emergency, sameVendorAssigned: false };
}

/** The deadline chosen by staff, within the configured bounds, counted from now (design §2, §4.2). */
export function deadlineProblem(hours: number, bounds: { min: number; max: number }): 'not_a_whole_number' | 'too_short' | 'too_long' | null {
  if (!Number.isInteger(hours)) return 'not_a_whole_number';
  if (hours < bounds.min) return 'too_short';
  if (hours > bounds.max) return 'too_long';
  return null;
}

/** When the reminder wakes up, or `null` when that moment has already passed (design §4.1). */
export function reminderAt(deadlineAt: Date, reminderBeforeHours: number, now: Date): Date | null {
  const at = new Date(deadlineAt.getTime() - reminderBeforeHours * 3_600_000);
  return at.getTime() <= now.getTime() ? null : at;
}

export type ReminderSkip =
  | 'deadline_changed'
  | 'rfq_not_waiting'
  | 'deadline_passed'
  | 'work_order_changed'
  | 'already_answered'
  | 'already_reminded';

/** The facts a waking reminder checks again, per invitation (design §4.1). */
export type ReminderFacts = {
  eventDeadlineAt: Date;
  rfqStatus: string;
  rfqDeadlineAt: Date | null;
  hasActivePo: boolean;
  workOrderStillEligible: boolean;
  invitationStatus: string;
  /** Any message from that vendor, including one still in review and only proposed as theirs. */
  hasMessage: boolean;
  alreadyReminded: boolean;
  now: Date;
};

/** Conditions 1–6 of design §4.1, in order; `null` means send. */
export function reminderSkip(facts: ReminderFacts): ReminderSkip | null {
  if (!facts.rfqDeadlineAt || facts.rfqDeadlineAt.getTime() !== facts.eventDeadlineAt.getTime()) return 'deadline_changed';
  if (facts.rfqStatus !== 'open' || facts.hasActivePo) return 'rfq_not_waiting';
  if (facts.now.getTime() >= facts.rfqDeadlineAt.getTime()) return 'deadline_passed';
  if (!facts.workOrderStillEligible) return 'work_order_changed';
  if (facts.invitationStatus !== 'sent' || facts.hasMessage) return 'already_answered';
  if (facts.alreadyReminded) return 'already_reminded';
  return null;
}

export type MismatchState = 'not_assigned_in_s1' | 'different_vendor_in_s1' | 'cancelled_still_assigned';

/**
 * S1 and S4 disagree about the vendor (design §10.7). Computed every time it is
 * read; it ends when the data agree, the work order closes, or staff record
 * that it was handled.
 */
export function assignmentMismatch(input: {
  poStatus: string;
  poWasSent: boolean;
  vendorNamesNormalized: readonly string[];
  /** An active PO for the same vendor that replaces a cancelled one. */
  replacedBySameVendor: boolean;
  answeredAt: Date | null;
  handledAt: Date | null;
  workOrder: WorkOrderState | null;
  alertHours: number;
  now: Date;
}): { state: MismatchState; alert: boolean } | null {
  if (input.handledAt || !input.workOrder || CLOSED_WORK.includes(input.workOrder.work_order_status)) return null;
  const assignee = (input.workOrder.assignee_ref ?? '').trim();
  const same = assignee !== '' && input.vendorNamesNormalized.includes(normalizeVendorName(assignee));
  if (input.poStatus === 'accepted') {
    if (assignee === '') {
      const since = input.answeredAt?.getTime() ?? input.now.getTime();
      return { state: 'not_assigned_in_s1', alert: input.now.getTime() - since >= input.alertHours * 3_600_000 };
    }
    return same ? null : { state: 'different_vendor_in_s1', alert: true };
  }
  if (input.poStatus === 'cancelled' && input.poWasSent && same && !input.replacedBySameVendor) {
    return { state: 'cancelled_still_assigned', alert: true };
  }
  return null;
}

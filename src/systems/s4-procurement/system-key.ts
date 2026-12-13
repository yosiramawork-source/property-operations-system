/** S4's key in `tenant_systems.system_key` and `workflow_runs.system_key`. */
export const S4_SYSTEM_KEY = 's4-procurement';

/** One vendor email to the procurement address (design §5.1). */
export const S4_MESSAGE_EVENT = 'procurement.message.received';

/** A button that makes the worker send emails (design §3). */
export const S4_EMAIL_EVENT = 'procurement.email.requested';

/** A reminder sleeping until `resume_at` (design §4.1). */
export const S4_REMINDER_EVENT = 'procurement.reminder.due';

/** Suffix of `events.external_id` for vendor emails, so one email sent to two systems is read by both (design §5.1). */
export const S4_EXTERNAL_ID_SUFFIX = '#procurement';

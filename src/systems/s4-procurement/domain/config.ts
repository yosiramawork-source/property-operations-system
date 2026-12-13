import { z } from 'zod';
import type { Queryable } from '../../../platform/state/db.ts';
import type { DateOrder } from '../../../shared/dates.ts';
import { SUPPORTED_CURRENCIES, type NumberFormat } from '../../../shared/money.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { S4_SYSTEM_KEY } from '../system-key.ts';

/**
 * S4 settings in `tenant_systems.config` (schema §15). Limits, windows and word
 * lists live here, not in code: a change after real data is a dated config
 * change (rules §6.3).
 */
export type OfficeContact = { name: string; phone: string; email: string };

export type S4Config = {
  inboundAddresses: string[];
  /** The From of S4's emails; `null` = the platform's SMTP_FROM (ADR-0018 item 4). */
  fromAddress: string | null;
  currency: string;
  numberFormat: NumberFormat;
  dateOrder: DateOrder;
  approvalLimitMinor: number;
  defaultDeadlineHours: number;
  deadlineMinHours: number;
  deadlineMaxHours: number;
  reminderBeforeHours: number;
  poAnswerAlertHours: number;
  poUnsentAlertMinutes: number;
  approvalAlertHours: number;
  assignmentAlertHours: number;
  kindConfidenceMin: number;
  conditionalPriceTerms: string[];
  officeContact: OfficeContact;
  reviewAlertHours: number;
  reviewExpiryHours: number;
  documentRetentionDays: number;
};

export const S4_DEFAULTS = {
  from_address: null as string | null,
  currency: 'USD',
  number_format: { decimal: '.', group: ',' } as NumberFormat,
  date_order: 'MDY' as DateOrder,
  approval_limit_minor: 100000,
  default_deadline_hours: 72,
  deadline_min_hours: 24,
  deadline_max_hours: 336,
  reminder_before_hours: 24,
  po_answer_alert_hours: 24,
  po_unsent_alert_minutes: 30,
  approval_alert_hours: 24,
  assignment_alert_hours: 4,
  kind_confidence_min: 0.8,
  conditional_price_terms: [
    'estimate', 'estimated', 'approx', 'approximately', 'starting at', 'starting from', 'per hour', 'hourly', '/hr',
    'call-out', 'callout', 'plus parts', 'parts extra', 'excluding parts', 'subject to', 'depending on', 'depends on',
    'assumes', 'assuming', 'provided that', 'if no',
  ],
  review_alert_hours: 8,
  review_expiry_hours: 72,
  document_retention_days: 180,
};

const lowerEmail = z.string().trim().toLowerCase().pipe(z.string().email());

export const S4ConfigSchema = z
  .object({
    inbound_addresses: z.array(lowerEmail).min(1),
    from_address: lowerEmail.nullable().default(S4_DEFAULTS.from_address),
    currency: z.enum(SUPPORTED_CURRENCIES).default('USD'),
    number_format: z
      .object({ decimal: z.enum(['.', ',']), group: z.enum([',', '.', ' ', "'", '']) })
      .refine((format) => format.decimal !== format.group, 'decimal and group separators must differ')
      .default(S4_DEFAULTS.number_format),
    date_order: z.enum(['MDY', 'DMY']).default(S4_DEFAULTS.date_order),
    approval_limit_minor: z.number().int().positive().default(S4_DEFAULTS.approval_limit_minor),
    default_deadline_hours: z.number().int().positive().default(S4_DEFAULTS.default_deadline_hours),
    deadline_min_hours: z.number().int().positive().default(S4_DEFAULTS.deadline_min_hours),
    deadline_max_hours: z.number().int().positive().max(24 * 60).default(S4_DEFAULTS.deadline_max_hours),
    reminder_before_hours: z.number().int().positive().default(S4_DEFAULTS.reminder_before_hours),
    po_answer_alert_hours: z.number().int().positive().default(S4_DEFAULTS.po_answer_alert_hours),
    po_unsent_alert_minutes: z.number().int().positive().default(S4_DEFAULTS.po_unsent_alert_minutes),
    approval_alert_hours: z.number().int().positive().default(S4_DEFAULTS.approval_alert_hours),
    assignment_alert_hours: z.number().int().positive().default(S4_DEFAULTS.assignment_alert_hours),
    kind_confidence_min: z.number().min(0).max(1).default(S4_DEFAULTS.kind_confidence_min),
    conditional_price_terms: z.array(z.string().trim().toLowerCase().min(2)).default(S4_DEFAULTS.conditional_price_terms),
    office_contact: z.object({
      name: z.string().trim().min(1).max(120),
      phone: z.string().trim().min(3).max(40),
      email: lowerEmail,
    }),
    review_alert_hours: z.number().int().positive().default(S4_DEFAULTS.review_alert_hours),
    review_expiry_hours: z.number().int().positive().max(24 * 60).default(S4_DEFAULTS.review_expiry_hours),
    document_retention_days: z.number().int().positive().default(S4_DEFAULTS.document_retention_days),
  })
  .refine((c) => c.from_address === null || c.inbound_addresses.includes(c.from_address), {
    message: 'from_address must be one of inbound_addresses, or vendors answer an address S4 does not read',
    path: ['from_address'],
  })
  .refine((c) => c.deadline_min_hours <= c.default_deadline_hours && c.default_deadline_hours <= c.deadline_max_hours, {
    message: 'default_deadline_hours must lie between deadline_min_hours and deadline_max_hours',
    path: ['default_deadline_hours'],
  })
  .refine((c) => c.reminder_before_hours < c.default_deadline_hours, {
    message: 'reminder_before_hours must be shorter than default_deadline_hours, or no reminder is ever sent',
    path: ['reminder_before_hours'],
  })
  .refine((c) => c.review_alert_hours < c.review_expiry_hours, {
    message: 'review_alert_hours must be shorter than review_expiry_hours, or the alert comes after the task expired',
    path: ['review_alert_hours'],
  });

/** Every problem with a config, as plain lines; empty when it is valid (alert `s4_config_invalid`). */
export function s4ConfigProblems(raw: unknown): string[] {
  const parsed = S4ConfigSchema.safeParse(raw);
  return parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`);
}

export function parseS4Config(raw: unknown): S4Config {
  const parsed = S4ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    // Permanent: retrying cannot fix a config; the alert tells the operator.
    throw new PermanentError(`invalid ${S4_SYSTEM_KEY} config: ${s4ConfigProblems(raw).join('; ')}`);
  }
  const c = parsed.data;
  return {
    inboundAddresses: c.inbound_addresses,
    fromAddress: c.from_address,
    currency: c.currency,
    numberFormat: c.number_format,
    dateOrder: c.date_order,
    approvalLimitMinor: c.approval_limit_minor,
    defaultDeadlineHours: c.default_deadline_hours,
    deadlineMinHours: c.deadline_min_hours,
    deadlineMaxHours: c.deadline_max_hours,
    reminderBeforeHours: c.reminder_before_hours,
    poAnswerAlertHours: c.po_answer_alert_hours,
    poUnsentAlertMinutes: c.po_unsent_alert_minutes,
    approvalAlertHours: c.approval_alert_hours,
    assignmentAlertHours: c.assignment_alert_hours,
    kindConfidenceMin: c.kind_confidence_min,
    conditionalPriceTerms: c.conditional_price_terms,
    officeContact: c.office_contact,
    reviewAlertHours: c.review_alert_hours,
    reviewExpiryHours: c.review_expiry_hours,
    documentRetentionDays: c.document_retention_days,
  };
}

/** The raw config row, `{}` when S4 is not switched on for the tenant. */
export async function readS4ConfigRaw(db: Queryable, tenantId: string): Promise<Record<string, unknown>> {
  const rows = await db.query<{ config: Record<string, unknown> }>(
    'SELECT config FROM tenant_systems WHERE tenant_id = $1 AND system_key = $2',
    [tenantId, S4_SYSTEM_KEY],
  );
  return rows[0]?.config ?? {};
}

export async function loadS4Config(db: Queryable, tenantId: string): Promise<S4Config> {
  return parseS4Config(await readS4ConfigRaw(db, tenantId));
}

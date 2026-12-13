import { z } from 'zod';
import type { Db } from '../../../platform/state/db.ts';
import { readTenantSystemConfig } from '../../../platform/tenancy/tenant-context.ts';
import { S2_SYSTEM_KEY } from '../system-key.ts';
import { SUPPORTED_CURRENCIES } from '../../../shared/money.ts';

/**
 * S2 settings in `tenant_systems.config` (schema §12). Thresholds and windows
 * live here, not in code, so a review after real data is a config change.
 */
export type S2Config = {
  inboundAddresses: string[];
  currency: string;
  numberFormat: { decimal: '.' | ','; group: ',' | '.' | ' ' | "'" | '' };
  dateOrder: 'MDY' | 'DMY';
  autoMatchLimitMinor: number;
  duplicateWindowDays: number;
  candidateWindowDays: number;
  reviewExpiryHours: number;
  reviewAlertHours: number;
  documentRetentionDays: number;
};

export const S2_DEFAULTS = {
  currency: 'USD',
  number_format: { decimal: '.', group: ',' },
  date_order: 'MDY',
  auto_match_limit_minor: 100_000,
  duplicate_window_days: 30,
  candidate_window_days: 90,
  review_expiry_hours: 168,
  review_alert_hours: 48,
  document_retention_days: 90,
} as const;

export const S2ConfigSchema = z
  .object({
    inbound_addresses: z.array(z.string().email()).min(1),
    currency: z.enum(SUPPORTED_CURRENCIES).default(S2_DEFAULTS.currency),
    number_format: z
      .object({ decimal: z.enum(['.', ',']), group: z.enum([',', '.', ' ', "'", '']) })
      .refine((format) => format.decimal !== format.group, 'decimal and group separators must differ')
      .default(S2_DEFAULTS.number_format),
    date_order: z.enum(['MDY', 'DMY']).default(S2_DEFAULTS.date_order),
    auto_match_limit_minor: z.number().int().positive().default(S2_DEFAULTS.auto_match_limit_minor),
    duplicate_window_days: z.number().int().positive().max(365).default(S2_DEFAULTS.duplicate_window_days),
    candidate_window_days: z.number().int().positive().max(730).default(S2_DEFAULTS.candidate_window_days),
    review_expiry_hours: z.number().int().positive().max(24 * 60).default(S2_DEFAULTS.review_expiry_hours),
    review_alert_hours: z.number().int().positive().default(S2_DEFAULTS.review_alert_hours),
    document_retention_days: z.number().int().positive().default(S2_DEFAULTS.document_retention_days),
  })
  .refine((config) => config.review_alert_hours < config.review_expiry_hours, {
    message: 'review_alert_hours must be shorter than review_expiry_hours, or the alert comes after the task expired',
  });

export function parseS2Config(raw: unknown): S2Config {
  const parsed = S2ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`invalid ${S2_SYSTEM_KEY} config: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; ')}`);
  }
  const config = parsed.data;
  return {
    inboundAddresses: config.inbound_addresses,
    currency: config.currency,
    numberFormat: config.number_format,
    dateOrder: config.date_order,
    autoMatchLimitMinor: config.auto_match_limit_minor,
    duplicateWindowDays: config.duplicate_window_days,
    candidateWindowDays: config.candidate_window_days,
    reviewExpiryHours: config.review_expiry_hours,
    reviewAlertHours: config.review_alert_hours,
    documentRetentionDays: config.document_retention_days,
  };
}

export async function loadS2Config(db: Db, tenantId: string): Promise<S2Config> {
  return parseS2Config(await readTenantSystemConfig(db, tenantId, S2_SYSTEM_KEY));
}

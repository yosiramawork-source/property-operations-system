import { z } from 'zod';
import type { Db } from '../../../platform/state/db.ts';
import { readTenantSystemConfig } from '../../../platform/tenancy/tenant-context.ts';
import { PermanentError } from '../../../shared/errors.ts';
import { S3_SYSTEM_KEY } from '../system-key.ts';

/**
 * S3 settings in `tenant_systems.config` (schema §12). Thresholds, windows and
 * word lists live here, not in code: a change after real data is a dated
 * config change (rules §6.3).
 */
export type PortalSender = { key: string; address: string };

export type S3Config = {
  inboundAddresses: string[];
  portalSenders: PortalSender[];
  listingCodePattern: string;
  currency: string;
  listingStaleDays: number;
  kindConfidenceMin: number;
  maintenanceKeywords: string[];
  maintenanceRedirectAddress: string;
  emergencyPhone: string;
  ackMinIntervalHours: number;
  redirectMinIntervalHours: number;
  contactAlertHours: number;
  reviewAlertHours: number;
  reviewExpiryHours: number;
  inquiryRetentionDays: number;
};

export const S3_DEFAULTS = {
  portal_senders: [] as PortalSender[],
  listing_code_pattern: '\\b[A-Z]{2,4}-[A-Z0-9]{1,5}\\b',
  currency: 'USD',
  listing_stale_days: 7,
  kind_confidence_min: 0.8,
  // "repair" and "perbaikan" are left out on purpose: prospects ask who handles repairs (schema §12).
  maintenance_keywords: ['leak', 'leaking', 'broken', 'not working', 'flood', 'flooding', 'no hot water', 'clogged', 'mold', 'bocor', 'rusak', 'mampet', 'banjir'],
  ack_min_interval_hours: 24,
  redirect_min_interval_hours: 24,
  contact_alert_hours: 4,
  review_alert_hours: 4,
  review_expiry_hours: 24,
  inquiry_retention_days: 90,
};

const lowerEmail = z.string().trim().toLowerCase().pipe(z.string().email());

export const S3ConfigSchema = z
  .object({
    inbound_addresses: z.array(lowerEmail).min(1),
    portal_senders: z
      .array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), address: lowerEmail }))
      .default(S3_DEFAULTS.portal_senders),
    listing_code_pattern: z
      .string()
      .min(1)
      .refine((pattern) => {
        try {
          new RegExp(pattern, 'gi');
          return true;
        } catch {
          return false;
        }
      }, 'listing_code_pattern is not a valid regular expression')
      .default(S3_DEFAULTS.listing_code_pattern),
    currency: z.string().regex(/^[A-Z]{3}$/).default(S3_DEFAULTS.currency),
    listing_stale_days: z.number().int().positive().max(90).default(S3_DEFAULTS.listing_stale_days),
    kind_confidence_min: z.number().min(0).max(1).default(S3_DEFAULTS.kind_confidence_min),
    maintenance_keywords: z.array(z.string().trim().min(2)).default(S3_DEFAULTS.maintenance_keywords),
    maintenance_redirect_address: lowerEmail,
    emergency_phone: z.string().trim().min(3).max(40),
    ack_min_interval_hours: z.number().int().positive().max(24 * 14).default(S3_DEFAULTS.ack_min_interval_hours),
    redirect_min_interval_hours: z.number().int().positive().max(24 * 14).default(S3_DEFAULTS.redirect_min_interval_hours),
    contact_alert_hours: z.number().int().positive().default(S3_DEFAULTS.contact_alert_hours),
    review_alert_hours: z.number().int().positive().default(S3_DEFAULTS.review_alert_hours),
    review_expiry_hours: z.number().int().positive().max(24 * 60).default(S3_DEFAULTS.review_expiry_hours),
    inquiry_retention_days: z.number().int().positive().default(S3_DEFAULTS.inquiry_retention_days),
  })
  .refine((config) => config.review_alert_hours < config.review_expiry_hours, {
    message: 'review_alert_hours must be shorter than review_expiry_hours, or the alert comes after the task expired',
  })
  .refine((config) => !config.portal_senders.some((p) => config.inbound_addresses.includes(p.address)), {
    message: 'a portal sender cannot be one of S3\'s own inbound addresses',
  });

/** Every problem with a config, as plain lines; empty when it is valid (alert `s3_config_invalid`). */
export function s3ConfigProblems(raw: unknown): string[] {
  const parsed = S3ConfigSchema.safeParse(raw);
  return parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`);
}

export function parseS3Config(raw: unknown): S3Config {
  const parsed = S3ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    // Permanent: retrying cannot fix a config; the alert tells the operator.
    throw new PermanentError(`invalid ${S3_SYSTEM_KEY} config: ${s3ConfigProblems(raw).join('; ')}`);
  }
  const c = parsed.data;
  return {
    inboundAddresses: c.inbound_addresses,
    portalSenders: c.portal_senders,
    listingCodePattern: c.listing_code_pattern,
    currency: c.currency,
    listingStaleDays: c.listing_stale_days,
    kindConfidenceMin: c.kind_confidence_min,
    maintenanceKeywords: c.maintenance_keywords,
    maintenanceRedirectAddress: c.maintenance_redirect_address,
    emergencyPhone: c.emergency_phone,
    ackMinIntervalHours: c.ack_min_interval_hours,
    redirectMinIntervalHours: c.redirect_min_interval_hours,
    contactAlertHours: c.contact_alert_hours,
    reviewAlertHours: c.review_alert_hours,
    reviewExpiryHours: c.review_expiry_hours,
    inquiryRetentionDays: c.inquiry_retention_days,
  };
}

export async function loadS3Config(db: Db, tenantId: string): Promise<S3Config> {
  return parseS3Config(await readTenantSystemConfig(db, tenantId, S3_SYSTEM_KEY));
}

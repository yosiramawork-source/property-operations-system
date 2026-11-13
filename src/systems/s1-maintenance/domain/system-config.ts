import { z } from 'zod';
import type { Db } from '../../../platform/state/db.ts';
import { readTenantSystemConfig } from '../../../platform/tenancy/tenant-context.ts';
import { DEFAULT_URGENCY_RULES, mergeUrgencyRules, type UrgencyRule } from './urgency.ts';
import { DUPLICATE_THRESHOLD, DUPLICATE_WINDOW_HOURS } from './duplicate.ts';

export const DEFAULT_THRESHOLDS = {
  category: 0.7,
  property: 0.85,
  duplicate: DUPLICATE_THRESHOLD,
  conflictGap: 0.05,
} as const;

export type S1Config = {
  thresholds: { category: number; property: number; duplicate: number; conflictGap: number };
  duplicateWindowHours: number;
  urgencyRules: UrgencyRule[];
  queueUrl: string | null;
  coordinatorEmails: string[];
  /** Extra recipients of emergency alerts only (rules §1.3). */
  propertyManagerEmails: string[];
};

const ConfigSchema = z.object({
  thresholds: z
    .object({
      category: z.number().min(0).max(1).optional(),
      property: z.number().min(0).max(1).optional(),
      duplicate: z.number().min(0).max(1).optional(),
      conflictGap: z.number().min(0).max(1).optional(),
    })
    .default({}),
  duplicate_window_hours: z.number().int().positive().optional(),
  urgency_rules: z
    .array(
      z.object({
        ruleId: z.string(),
        keywords: z.array(z.string()).min(1),
        minUrgency: z.enum(['emergency', 'urgent', 'routine']),
      }),
    )
    .optional(),
  queue_url: z.string().url().optional(),
  coordinator_emails: z.array(z.string()).optional(),
  property_manager_emails: z.array(z.string()).optional(),
});

/**
 * Thresholds live in `tenant_systems.config`, not in code (design §6), so a
 * review after 100 real requests is a config change, not a deployment.
 */
export async function loadS1Config(db: Db, tenantId: string): Promise<S1Config> {
  const raw = await readTenantSystemConfig(db, tenantId, 's1-maintenance');
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`invalid s1-maintenance config for tenant ${tenantId}: ${parsed.error.message}`);
  }
  const config = parsed.data;
  return {
    thresholds: {
      category: config.thresholds.category ?? DEFAULT_THRESHOLDS.category,
      property: config.thresholds.property ?? DEFAULT_THRESHOLDS.property,
      duplicate: config.thresholds.duplicate ?? DEFAULT_THRESHOLDS.duplicate,
      conflictGap: config.thresholds.conflictGap ?? DEFAULT_THRESHOLDS.conflictGap,
    },
    duplicateWindowHours: config.duplicate_window_hours ?? DUPLICATE_WINDOW_HOURS,
    urgencyRules: mergeUrgencyRules(config.urgency_rules ?? [...DEFAULT_URGENCY_RULES]),
    queueUrl: config.queue_url ?? null,
    coordinatorEmails: config.coordinator_emails ?? [],
    propertyManagerEmails: config.property_manager_emails ?? [],
  };
}

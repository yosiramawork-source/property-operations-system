import type { Pipeline } from '../../../platform/orchestration/types.ts';
import { loadS2Config } from '../domain/config.ts';
import { S2_EVENT_TYPE, S2_SYSTEM_KEY } from '../system-key.ts';
import { checkStep } from './check.ts';
import { extractStep } from './extract.ts';
import { prepareStep, readTextStep } from './prepare.ts';
import { resolveDecisionStep } from './resolve-decision.ts';

/** One invoice document: open it, read it, extract, check, then match, mark duplicate, or ask a person. */
export const INVOICE_PIPELINE: Pipeline = {
  systemKey: S2_SYSTEM_KEY,
  eventType: S2_EVENT_TYPE,
  steps: [prepareStep, readTextStep, extractStep, checkStep, resolveDecisionStep],
  // Seven days by default (design §11): finance staff do not look every day.
  reviewExpiryHours: async (db, tenantId) => (await loadS2Config(db, tenantId)).reviewExpiryHours,
};

export const PIPELINES: Pipeline[] = [INVOICE_PIPELINE];

import type { Pipeline } from '../../../platform/orchestration/types.ts';
import { S3_EVENT_TYPE, S3_SYSTEM_KEY } from '../system-key.ts';
import { checkStep } from './check.ts';
import { extractStep } from './extract.ts';
import { resolveDecisionStep } from './resolve-decision.ts';
import { sendRedirectStep } from './send-redirect.ts';

/**
 * One email to the leasing address (design §8): extract, check, send the
 * maintenance redirect when it is a repair report, then record the lead and
 * reply, or ask a person. The inquiry itself is created at intake.
 */
export const INQUIRY_PIPELINE: Pipeline = {
  systemKey: S3_SYSTEM_KEY,
  eventType: S3_EVENT_TYPE,
  steps: [extractStep, checkStep, sendRedirectStep, resolveDecisionStep],
};

export const PIPELINES: Pipeline[] = [INQUIRY_PIPELINE];

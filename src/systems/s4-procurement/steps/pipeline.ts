import type { Pipeline } from '../../../platform/orchestration/types.ts';
import { loadS4Config } from '../domain/config.ts';
import { S4_EMAIL_EVENT, S4_MESSAGE_EVENT, S4_REMINDER_EVENT, S4_SYSTEM_KEY } from '../system-key.ts';
import { checkStep, resolveDecisionStep } from './decide.ts';
import { loadStep, readbackStep, recheckStep, sendStep } from './email.ts';
import { extractStep, identifyStep, readDocumentsStep } from './intake-steps.ts';
import { remindStep } from './reminder.ts';

/** S4's own expiry, also for a task the worker opens itself after an error. */
const reviewExpiryHours: Pipeline['reviewExpiryHours'] = async (db, tenantId) => (await loadS4Config(db, tenantId)).reviewExpiryHours;

/** One vendor email (design §5, §6): the PDF is read before identification, so a code inside the PDF counts. */
export const MESSAGE_PIPELINE: Pipeline = {
  systemKey: S4_SYSTEM_KEY,
  eventType: S4_MESSAGE_EVENT,
  steps: [readDocumentsStep, identifyStep, extractStep, checkStep, resolveDecisionStep],
  reviewExpiryHours,
};

/** Every email a button asks for (design §3, §8). */
export const EMAIL_PIPELINE: Pipeline = {
  systemKey: S4_SYSTEM_KEY,
  eventType: S4_EMAIL_EVENT,
  steps: [loadStep, recheckStep, sendStep, readbackStep],
  reviewExpiryHours,
};

/** The one reminder before a deadline (design §4.1). */
export const REMINDER_PIPELINE: Pipeline = {
  systemKey: S4_SYSTEM_KEY,
  eventType: S4_REMINDER_EVENT,
  steps: [remindStep],
  reviewExpiryHours,
};

export const PIPELINES: Pipeline[] = [MESSAGE_PIPELINE, EMAIL_PIPELINE, REMINDER_PIPELINE];

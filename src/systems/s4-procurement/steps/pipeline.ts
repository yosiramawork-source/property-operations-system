import type { Pipeline } from '../../../platform/orchestration/types.ts';
import { S4_EMAIL_EVENT, S4_REMINDER_EVENT, S4_SYSTEM_KEY } from '../system-key.ts';
import { loadStep, readbackStep, recheckStep, sendStep } from './email.ts';
import { remindStep } from './reminder.ts';

/** Every email a button asks for (design §3, §8). */
export const EMAIL_PIPELINE: Pipeline = {
  systemKey: S4_SYSTEM_KEY,
  eventType: S4_EMAIL_EVENT,
  steps: [loadStep, recheckStep, sendStep, readbackStep],
};

/** The one reminder before a deadline (design §4.1). */
export const REMINDER_PIPELINE: Pipeline = {
  systemKey: S4_SYSTEM_KEY,
  eventType: S4_REMINDER_EVENT,
  steps: [remindStep],
};

export const PIPELINES: Pipeline[] = [EMAIL_PIPELINE, REMINDER_PIPELINE];

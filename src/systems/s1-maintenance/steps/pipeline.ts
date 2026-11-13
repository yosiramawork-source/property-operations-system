import type { Pipeline } from '../../../platform/orchestration/types.ts';
import { prepareStep } from './prepare.ts';
import { mergeFollowupStep } from './merge-followup.ts';
import { extractStep } from './extract.ts';
import { matchPropertyStep } from './match-property.ts';
import { applyUrgencyStep } from './apply-urgency.ts';
import { alertEmergencyStep } from './alert-emergency.ts';
import { detectDuplicateStep } from './detect-duplicate.ts';
import { gateStep } from './gate.ts';
import { resolveDecisionStep } from './resolve-decision.ts';
import { createWorkOrderStep } from './create-work-order.ts';
import { notifyStep } from './notify.ts';

const ANALYSIS_STEPS = [
  matchPropertyStep,
  applyUrgencyStep,
  alertEmergencyStep,
  detectDuplicateStep,
  gateStep,
  resolveDecisionStep,
  createWorkOrderStep,
  notifyStep,
];

export const RECEIVED_PIPELINE: Pipeline = {
  systemKey: 's1-maintenance',
  eventType: 'maintenance.request.received',
  steps: [prepareStep, extractStep, ...ANALYSIS_STEPS],
};

export const FOLLOWUP_PIPELINE: Pipeline = {
  systemKey: 's1-maintenance',
  eventType: 'maintenance.request.followup',
  steps: [mergeFollowupStep, extractStep, ...ANALYSIS_STEPS],
};

export const PIPELINES: Pipeline[] = [RECEIVED_PIPELINE, FOLLOWUP_PIPELINE];

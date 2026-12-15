import type { Config } from '../config.ts';
import type { Db } from '../state/db.ts';
import type { TenantContext } from '../tenancy/tenant-context.ts';
import type { LlmProvider } from '../llm/types.ts';
import type { MailSender } from '../adapters/email/smtp-sender.ts';

export type HitlReason =
  | 'low_confidence'
  | 'possible_duplicate'
  | 'rule_conflict'
  | 'threshold_exceeded'
  | 'master_data_change';

export type StepOutcome =
  | { kind: 'continue'; output?: unknown }
  | {
      kind: 'wait_human';
      reason: HitlReason;
      summary: string;
      proposed?: unknown;
      output?: unknown;
    }
  | { kind: 'reject'; reason: string; output?: unknown }
  | { kind: 'done'; output?: unknown };

export type StepContext = {
  db: Db;
  config: Config;
  tenant: TenantContext;
  llm: LlmProvider;
  mail: MailSender;
  runId: string;
  eventId: string | null;
  stepName: string;
  attempt: number;
  /** Successful outputs of earlier steps in this run, keyed by step name. */
  outputs: Record<string, unknown>;
};

export type Step = {
  name: string;
  run(ctx: StepContext): Promise<StepOutcome>;
};

export type Pipeline = {
  systemKey: string;
  eventType: string;
  steps: Step[];
  /**
   * How long a task for a person stays open, from the tenant's configuration.
   * Without it a task expires after 24 hours (`openTask`).
   */
  reviewExpiryHours?(db: Db, tenantId: string): Promise<number>;
};

export type RunOutcome = {
  runId: string;
  status: string;
  stepsRun: string[];
};

export type StepRecord = {
  step_name: string;
  attempt: number;
  output: unknown;
  status: string;
};

export type RunRow = {
  id: string;
  tenant_id: string;
  system_key: string;
  event_id: string | null;
  status: string;
  attempt: number;
};

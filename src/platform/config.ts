/**
 * Environment configuration. Fails fast and names the variable that is wrong:
 * a worker that starts with half a mailbox configuration is worse than one
 * that refuses to start.
 */
import { z } from 'zod';

export const SYSTEM_KEY = 's1-maintenance';

export type ImapConfig = { host: string; port: number; secure: boolean; user: string; password: string };
export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  password: string | null;
  from: string;
};
export type MailConfig = {
  mode: 'fixture' | 'imap';
  fixtureDir: string;
  attachmentDir: string;
  imap: ImapConfig | null;
  smtp: SmtpConfig | null;
  selfAddresses: string[];
  coordinatorEmails: string[];
  maxAttachmentBytes: number;
  /** INBOUND_SENDER_ALLOWLIST: empty accepts every sender (see adapters/email/filter.ts). */
  senderAllowlist: string[];
};
export type LlmConfig = {
  mode: 'fake' | 'openai';
  baseUrl: string | null;
  apiKey: string | null;
  model: string;
  timeoutMs: number;
  /** USD per million tokens, used for the cost ledger and the monthly budget. */
  pricing: { inputUsdPerMTok: number; outputUsdPerMTok: number };
};
export type Config = {
  databaseUrl: string;
  testDatabaseUrl: string | null;
  tenantId: string;
  internalApiPort: number;
  internalApiToken: string;
  pollIntervalMs: number;
  retention: { rawPayloadDays: number; attachmentDays: number };
  /** The operator, not the client: alerts and the weekly report go here. */
  opsAlertEmails: string[];
  mail: MailConfig;
  llm: LlmConfig;
};

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  TEST_DATABASE_URL: z.string().min(1).optional(),
  TENANT_ID: z.string().min(1),
  INTERNAL_API_PORT: z.coerce.number().int().positive().default(8787),
  INTERNAL_API_TOKEN: z.string().min(1),
  MAIL_MODE: z.enum(['fixture', 'imap']).default('fixture'),
  FIXTURE_EMAIL_DIR: z.string().default('./fixtures/email'),
  ATTACHMENT_DIR: z.string().default('./data/attachments'),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),
  RETENTION_RAW_PAYLOAD_DAYS: z.coerce.number().int().positive().default(90),
  RETENTION_ATTACHMENT_DAYS: z.coerce.number().int().positive().default(90),
  MAX_ATTACHMENT_BYTES: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  IMAP_HOST: z.string().optional(),
  IMAP_PORT: z.coerce.number().int().positive().default(993),
  IMAP_SECURE: z.string().optional(),
  IMAP_USER: z.string().optional(),
  IMAP_PASSWORD: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.string().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  SELF_ADDRESSES: z.string().default(''),
  COORDINATOR_EMAILS: z.string().default(''),
  OPS_ALERT_EMAILS: z.string().default(''),
  INBOUND_SENDER_ALLOWLIST: z.string().default(''),
  LLM_MODE: z.enum(['fake', 'openai']).default('fake'),
  LLM_BASE_URL: z.string().optional(),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().default('gpt-4o-mini'),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  LLM_INPUT_USD_PER_MTOK: z.coerce.number().nonnegative().default(0.15),
  LLM_OUTPUT_USD_PER_MTOK: z.coerce.number().nonnegative().default(0.6),
});

const EXAMPLE_API_TOKENS = new Set(['dev-token-change-me']);

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
}

function asBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return value.toLowerCase() === 'true' || value === '1';
}

function required(value: string | undefined, name: string): string {
  if (!value || value.trim() === '') {
    throw new Error(`Invalid environment: ${name} is required`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment: ${detail}`);
  }
  const e = parsed.data;

  let imap: ImapConfig | null = null;
  let smtp: SmtpConfig | null = null;

  if (e.MAIL_MODE === 'imap') {
    // A real mailbox means real client data behind the API. The value shipped in
    // .env.example grants admin and is public, so it must not survive that step.
    if (EXAMPLE_API_TOKENS.has(e.INTERNAL_API_TOKEN)) {
      throw new Error(
        'Invalid environment: INTERNAL_API_TOKEN is still the example value; set a real secret before using MAIL_MODE=imap',
      );
    }
    imap = {
      host: required(e.IMAP_HOST, 'IMAP_HOST'),
      port: e.IMAP_PORT,
      secure: asBool(e.IMAP_SECURE, true),
      user: required(e.IMAP_USER, 'IMAP_USER'),
      password: required(e.IMAP_PASSWORD, 'IMAP_PASSWORD'),
    };
    smtp = {
      host: required(e.SMTP_HOST, 'SMTP_HOST'),
      port: e.SMTP_PORT,
      secure: asBool(e.SMTP_SECURE, false),
      user: e.SMTP_USER ?? null,
      password: e.SMTP_PASSWORD ?? null,
      from: required(e.SMTP_FROM, 'SMTP_FROM'),
    };
  }

  // Without a mailbox, outgoing mail is still useful: alerts, the weekly report
  // and the pipeline's replies can go to a local catcher (docker-compose.local.yml)
  // or a real server. Only configured when SMTP_HOST is set.
  if (!smtp && e.SMTP_HOST && e.SMTP_HOST.trim() !== '') {
    smtp = {
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      secure: asBool(e.SMTP_SECURE, false),
      user: e.SMTP_USER ?? null,
      password: e.SMTP_PASSWORD ?? null,
      from: required(e.SMTP_FROM, 'SMTP_FROM'),
    };
  }

  if (e.LLM_MODE === 'openai') {
    required(e.LLM_BASE_URL, 'LLM_BASE_URL');
    required(e.LLM_API_KEY, 'LLM_API_KEY');
  }

  return {
    databaseUrl: e.DATABASE_URL,
    testDatabaseUrl: e.TEST_DATABASE_URL ?? null,
    tenantId: e.TENANT_ID,
    internalApiPort: e.INTERNAL_API_PORT,
    internalApiToken: e.INTERNAL_API_TOKEN,
    pollIntervalMs: e.POLL_INTERVAL_MS,
    retention: {
      rawPayloadDays: e.RETENTION_RAW_PAYLOAD_DAYS,
      attachmentDays: e.RETENTION_ATTACHMENT_DAYS,
    },
    opsAlertEmails: splitList(e.OPS_ALERT_EMAILS),
    mail: {
      mode: e.MAIL_MODE,
      fixtureDir: e.FIXTURE_EMAIL_DIR,
      attachmentDir: e.ATTACHMENT_DIR,
      imap,
      smtp,
      selfAddresses: splitList(e.SELF_ADDRESSES),
      coordinatorEmails: splitList(e.COORDINATOR_EMAILS),
      maxAttachmentBytes: e.MAX_ATTACHMENT_BYTES,
      senderAllowlist: splitList(e.INBOUND_SENDER_ALLOWLIST),
    },
    llm: {
      mode: e.LLM_MODE,
      baseUrl: e.LLM_BASE_URL ?? null,
      apiKey: e.LLM_API_KEY ?? null,
      model: e.LLM_MODEL,
      timeoutMs: e.LLM_TIMEOUT_MS,
      pricing: {
        inputUsdPerMTok: e.LLM_INPUT_USD_PER_MTOK,
        outputUsdPerMTok: e.LLM_OUTPUT_USD_PER_MTOK,
      },
    },
  };
}

const REQUIRED_FOR_BOOT = ['DATABASE_URL', 'TENANT_ID', 'INTERNAL_API_TOKEN'] as const;

/** A structured description of what is configured, safe to log. */
export function describeConfig(config: Config): Record<string, unknown> {
  return {
    tenant_id: config.tenantId,
    mail_mode: config.mail.mode,
    mail_from: config.mail.smtp?.from ?? null,
    self_addresses: config.mail.selfAddresses,
    coordinator_count: config.mail.coordinatorEmails.length,
    llm_mode: config.llm.mode,
    llm_model: config.llm.model,
    poll_interval_ms: config.pollIntervalMs,
    missing_required: REQUIRED_FOR_BOOT.filter((key) => !process.env[key]),
  };
}

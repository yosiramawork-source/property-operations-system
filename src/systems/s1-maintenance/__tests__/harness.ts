import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { loadConfig, type Config } from '../../../platform/config.ts';
import type { Db } from '../../../platform/state/db.ts';
import { TEST_DATABASE_URL } from '../../../platform/state/__tests__/test-db.ts';
import { FakeLlmProvider } from '../../../platform/llm/types.ts';
import { FakeMailSender } from '../../../platform/adapters/email/smtp-sender.ts';
import { parseEml, type InboundEmail } from '../../../platform/adapters/email/normalize.ts';
import { runOnce } from '../../../platform/orchestration/worker.ts';
import { PIPELINES } from '../steps/pipeline.ts';
import { normalizeAddress } from '../../../shared/text.ts';

export const FIXTURES = path.resolve(import.meta.dirname, '../../../../fixtures/email');

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    DATABASE_URL: TEST_DATABASE_URL,
    TENANT_ID: 'tnt_test',
    INTERNAL_API_TOKEN: 'test-token',
    MAIL_MODE: 'fixture',
    FIXTURE_EMAIL_DIR: FIXTURES,
    ATTACHMENT_DIR: path.join(process.cwd(), 'tmp', 'attachments'),
    SELF_ADDRESSES: 'maintenance@example.com',
    COORDINATOR_EMAILS: 'coordinator@example.com',
    LLM_MODE: 'fake',
    LLM_MODEL: 'fake-model',
    ...overrides,
  });
}

export async function loadEmail(name: string): Promise<InboundEmail> {
  return parseEml(await readFile(path.join(FIXTURES, name)));
}

export function extractionJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    property_reference: 'Harbour View Apartments',
    unit_reference: '4B',
    issue_category: 'plumbing',
    description_normalized: 'Kitchen tap dripping, water pooling under the sink',
    urgency: 'routine',
    access_notes: null,
    reporter: { name: 'Sari Wulandari', contact: 'sari@example.com', relation: 'tenant' },
    media_refs: [],
    missing_fields: [],
    confidence: { issue_category: 0.93, property_reference: 0.96 },
    ...overrides,
  });
}

export async function seedProperty(
  db: Db,
  tenantId: string,
  property: { id: string; label: string; unit?: string | null; address: string; aliases?: string[] },
): Promise<void> {
  await db.query(
    `INSERT INTO s1_properties (id, tenant_id, source, label, unit_reference, normalized_address, aliases, city, country)
     VALUES ($1,$2,'manual',$3,$4,$5,$6,'Sydney','AU')`,
    [
      property.id,
      tenantId,
      property.label,
      property.unit ?? null,
      normalizeAddress(property.address),
      property.aliases ?? [],
    ],
  );
}

export type Harness = {
  db: Db;
  config: Config;
  llm: FakeLlmProvider;
  mail: FakeMailSender;
  drain: () => Promise<void>;
};

export function harness(db: Db, config: Config, options: {
  llm?: FakeLlmProvider;
  mail?: FakeMailSender;
} = {}): Harness {
  const llm = options.llm ?? new FakeLlmProvider([extractionJson()]);
  const mail = options.mail ?? new FakeMailSender();
  return {
    db,
    config,
    llm,
    mail,
    async drain() {
      for (let round = 0; round < 6; round += 1) {
        const outcomes = await runOnce({ db, config, llm, mail }, PIPELINES, { limit: 10 });
        if (outcomes.length === 0) return;
      }
      throw new Error('pipeline did not settle');
    },
  };
}

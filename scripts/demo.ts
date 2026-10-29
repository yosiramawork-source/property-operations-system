/**
 * Offline demonstration of the whole pipeline against the local database:
 * real Postgres, real HTTP-shaped code, fixture emails, and a *canned* model.
 *
 * The canned responses are the point: this script proves the plumbing, not the
 * intelligence. A real run needs LLM_MODE=openai.
 */
import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { loadConfig } from '../src/platform/config.ts';
import { createDb } from '../src/platform/state/db.ts';
import { parseEml } from '../src/platform/adapters/email/normalize.ts';
import { FixtureMailSource } from '../src/platform/adapters/email/fixture-source.ts';
import { FakeMailSender } from '../src/platform/adapters/email/smtp-sender.ts';
import { FakeLlmProvider } from '../src/platform/llm/types.ts';
import { runOnce } from '../src/platform/orchestration/worker.ts';
import { kpi } from '../src/platform/observability/metrics.ts';
import { ingestEmail } from '../src/systems/s1-maintenance/steps/ingest-email.ts';
import { PIPELINES } from '../src/systems/s1-maintenance/steps/pipeline.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

function canned(text: string): string {
  const lower = text.toLowerCase();
  const base = {
    access_notes: null,
    media_refs: [],
    missing_fields: [],
  };
  if (lower.includes('air conditioner')) {
    return JSON.stringify({
      ...base,
      property_reference: 'Harbour View Apartments',
      unit_reference: '12A',
      issue_category: 'hvac',
      description_normalized: 'Air conditioner not cooling since Monday',
      urgency: 'routine',
      reporter: { name: 'Budi Santoso', contact: 'budi@example.com', relation: 'tenant' },
      confidence: { issue_category: 0.91, property_reference: 0.93 },
    });
  }
  if (lower.includes('water heater')) {
    return JSON.stringify({
      ...base,
      property_reference: 'Harbour View Apartments',
      unit_reference: '12A',
      issue_category: 'appliance',
      description_normalized: 'Water heater shows error code, no hot water',
      urgency: 'routine',
      reporter: { name: 'Budi Santoso', contact: 'budi@example.com', relation: 'tenant' },
      confidence: { issue_category: 0.88, property_reference: 0.94 },
    });
  }
  if (lower.includes('tap')) {
    return JSON.stringify({
      ...base,
      property_reference: 'Harbour View Apartments',
      unit_reference: '4B',
      issue_category: 'plumbing',
      description_normalized: 'Kitchen tap dripping, water pooling under the sink',
      urgency: 'routine',
      reporter: { name: 'Sari Wulandari', contact: 'sari@example.com', relation: 'tenant' },
      confidence: { issue_category: 0.93, property_reference: 0.96 },
    });
  }
  return JSON.stringify({
    ...base,
    property_reference: null,
    unit_reference: null,
    issue_category: 'other',
    description_normalized: text.slice(0, 200),
    urgency: 'routine',
    reporter: { name: null, contact: null, relation: 'unknown' },
    confidence: { issue_category: 0.55, property_reference: 0 },
  });
}

const llm = new FakeLlmProvider((request) => canned(request.user));
const mail = new FakeMailSender();

const files = (await readdir(config.mail.fixtureDir)).filter((file) => file.endsWith('.eml')).sort();
const source = new FixtureMailSource(config.mail.fixtureDir);
void source;

for (const file of files) {
  const raw = await readFile(path.join(config.mail.fixtureDir, file));
  const email = await parseEml(raw);
  const result = await ingestEmail({ db, config }, email);
  console.log(`${file}: ${result.kind}${result.kind === 'skipped' ? ` (${result.reason})` : ''}`);
}

for (let round = 0; round < 5; round += 1) {
  const outcomes = await runOnce({ db, config, llm, mail }, PIPELINES, { limit: 20 });
  if (outcomes.length === 0) break;
  for (const outcome of outcomes) console.log(`run ${outcome.runId}: ${outcome.status}`);
}

const requests = await db.query<{ reference_code: string; status: string; urgency: string; issue_category: string }>(
  `SELECT reference_code, status, urgency, issue_category FROM s1_requests
    WHERE tenant_id = $1 ORDER BY opened_at`,
  [config.tenantId],
);
console.log('\nrequests:');
for (const request of requests) {
  console.log(`  ${request.reference_code}  ${request.status.padEnd(13)} ${request.urgency.padEnd(9)} ${request.issue_category}`);
}

const metrics = await kpi(db, {
  tenantId: config.tenantId,
  from: new Date(Date.now() - 7 * 86400_000),
  to: new Date(Date.now() + 86400_000),
});
console.log('\nkpi:', JSON.stringify(metrics));
console.log('outbound mails:', mail.sent.length);

await db.close();

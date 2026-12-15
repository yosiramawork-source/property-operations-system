import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadConfig } from '../src/platform/config.ts';
import { createProvider } from '../src/platform/llm/index.ts';
import * as extractV3 from '../src/systems/s1-maintenance/prompts/extract-v3.ts';
import * as extractV4 from '../src/systems/s1-maintenance/prompts/extract-v4.ts';
import { validateExtraction } from '../src/systems/s1-maintenance/domain/extraction-schema.ts';
import { decideUrgency } from '../src/systems/s1-maintenance/domain/urgency.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

/** `--prompt extract-v3` evaluates the previous version; without it, the prompt the pipeline uses. */
const PROMPTS = { 'extract-v3': extractV3, 'extract-v4': extractV4 } as const;
const { values: options } = parseArgs({ options: { prompt: { type: 'string', default: 'extract-v4' } } });
if (!Object.hasOwn(PROMPTS, options.prompt)) {
  console.error(`unknown prompt ${options.prompt}; choose one of ${Object.keys(PROMPTS).join(', ')}`);
  process.exit(2);
}
const { EXTRACT_SYSTEM_PROMPT, EXTRACT_PROMPT_VERSION, buildExtractUserPrompt } = PROMPTS[options.prompt as keyof typeof PROMPTS];

const CASE_FILE = path.resolve(import.meta.dirname, '../fixtures/golden/cases.json');

const CaseSchema = z.object({
  id: z.string(),
  subject: z.string(),
  text: z.string(),
  expected: z.object({
    issue_category: z.string(),
    urgency: z.string(),
    property_reference: z.string().nullable(),
    unit_reference: z.string().nullable(),
  }),
});

const DatasetSchema = z.object({
  version: z.number(),
  cases: z.array(CaseSchema).min(20),
});

const dataset = DatasetSchema.parse(JSON.parse(await readFile(CASE_FILE, 'utf8')));
const config = loadConfig();

if (config.llm.mode !== 'openai') {
  // Refusing beats inventing numbers: an evaluation without a real model
  // proves nothing about the prompt.
  console.error('LLM_MODE must be openai to run an evaluation. Set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL.');
  console.error(`dataset ok: ${dataset.cases.length} cases, version ${dataset.version}, prompt ${EXTRACT_PROMPT_VERSION}`);
  process.exit(2);
}

const provider = createProvider(config);
let categoryHits = 0;
let urgencyHits = 0;
let propertyHits = 0;
let unitHits = 0;
const categoryTotal = dataset.cases.length;
const confusion: Record<string, number> = {};
const failures: { id: string; field: string; expected: string | null; got: string | null }[] = [];
const perCase: {
  id: string;
  category_ok: boolean;
  property_ok: boolean;
  confidence: { issue_category: number | null; property_reference: number | null; urgency: number | null };
}[] = [];
const emergencyMissed: string[] = [];
let inputTokens = 0;
let outputTokens = 0;
let totalLatencyMs = 0;
let servedModel: string | null = null;
const slowest: { id: string; latency_ms: number }[] = [];
const retries: { id: string; attempt: number; reason: string }[] = [];
const PROVIDER_RETRY_WAITS_MS = [15_000, 30_000, 60_000];
let answered = 0;

for (const testCase of dataset.cases) {
  // Same source text the pipeline grounds and scores against
  // (loadSourceText: subject line first, then the body).
  const sourceText = [testCase.subject.trim(), testCase.text].filter(Boolean).join('\n');

  const missAll = (reason: string): void => {
    failures.push({ id: testCase.id, field: 'all', expected: null, got: reason });
    if (testCase.expected.urgency === 'emergency') emergencyMissed.push(testCase.id);
  };

  // A failed call is a miss for that case, not the end of the evaluation.
  // A provider that is unavailable or rate limited (429/5xx) is retried after a
  // pause, as the worker would; the retry is counted so it stays visible. A
  // timeout is not retried: a slow model is a finding, not noise.
  const started = Date.now();
  let response: Awaited<ReturnType<typeof provider.complete>>;
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        response = await provider.complete({
          system: EXTRACT_SYSTEM_PROMPT,
          user: buildExtractUserPrompt({ subject: testCase.subject, text: testCase.text, receivedAt: new Date().toISOString() }),
          model: config.llm.model,
          maxOutputTokens: 700,
          timeoutMs: config.llm.timeoutMs,
          responseFormat: 'json',
        });
        break;
      } catch (error) {
        const unavailable = /llm unavailable \((429|5\d\d)\)/.test((error as Error).message);
        if (!unavailable || attempt >= PROVIDER_RETRY_WAITS_MS.length) throw error;
        retries.push({ id: testCase.id, attempt: attempt + 1, reason: (error as Error).message.slice(0, 80) });
        await new Promise((resolve) => setTimeout(resolve, PROVIDER_RETRY_WAITS_MS[attempt]));
      }
    }
  } catch (error) {
    const elapsed = Date.now() - started;
    totalLatencyMs += elapsed;
    slowest.push({ id: testCase.id, latency_ms: elapsed });
    confusion.llm_error = (confusion.llm_error ?? 0) + 1;
    missAll(`llm_error after ${elapsed} ms: ${(error as Error).message}`);
    continue;
  }

  inputTokens += response.inputTokens;
  outputTokens += response.outputTokens;
  totalLatencyMs += response.latencyMs;
  slowest.push({ id: testCase.id, latency_ms: response.latencyMs });
  servedModel = response.model;
  answered += 1;

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(response.text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim());
  } catch {
    confusion.invalid_json = (confusion.invalid_json ?? 0) + 1;
    missAll(`invalid_json: ${response.text.slice(0, 120)}`);
    continue;
  }

  const validation = validateExtraction(parsed, sourceText);
  if (!validation.ok) {
    confusion.invalid_schema = (confusion.invalid_schema ?? 0) + 1;
    missAll(`invalid_schema: ${validation.errors.join('; ').slice(0, 200)}`);
    continue;
  }
  const value = validation.value;
  if (value.issue_category === testCase.expected.issue_category) categoryHits += 1;
  else {
    const key = `${testCase.expected.issue_category}->${value.issue_category}`;
    confusion[key] = (confusion[key] ?? 0) + 1;
    failures.push({ id: testCase.id, field: 'issue_category', expected: testCase.expected.issue_category, got: value.issue_category });
  }

  const urgency = decideUrgency({
    text: sourceText,
    modelUrgency: value.urgency,
    category: value.issue_category,
  });
  if (urgency.urgency === testCase.expected.urgency) urgencyHits += 1;
  else {
    failures.push({
      id: testCase.id,
      field: 'urgency',
      expected: testCase.expected.urgency,
      got: `${urgency.urgency} (model said ${value.urgency})`,
    });
  }
  if (testCase.expected.urgency === 'emergency' && urgency.urgency !== 'emergency') emergencyMissed.push(testCase.id);

  const normalize = (input: string | null): string => (input ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalize(value.property_reference) === normalize(testCase.expected.property_reference)) propertyHits += 1;
  else {
    failures.push({ id: testCase.id, field: 'property_reference', expected: testCase.expected.property_reference, got: value.property_reference });
  }
  if (normalize(value.unit_reference) === normalize(testCase.expected.unit_reference)) unitHits += 1;
  else {
    failures.push({ id: testCase.id, field: 'unit_reference', expected: testCase.expected.unit_reference, got: value.unit_reference });
  }

  // T-B3: thresholds are chosen from how confident the model was when it was
  // right and when it was wrong, so record both per case.
  perCase.push({
    id: testCase.id,
    category_ok: value.issue_category === testCase.expected.issue_category,
    property_ok: normalize(value.property_reference) === normalize(testCase.expected.property_reference),
    confidence: {
      issue_category: value.confidence.issue_category ?? null,
      property_reference: value.confidence.property_reference ?? null,
      urgency: value.confidence.urgency ?? null,
    },
  });
}

const emergencyCases = dataset.cases.filter((testCase) => testCase.expected.urgency === 'emergency').length;
const report = {
  run_at: new Date().toISOString(),
  dataset_version: dataset.version,
  prompt_version: EXTRACT_PROMPT_VERSION,
  model: config.llm.model,
  served_model: servedModel,
  cases: categoryTotal,
  accuracy: {
    issue_category: Number((categoryHits / categoryTotal).toFixed(3)),
    urgency: Number((urgencyHits / categoryTotal).toFixed(3)),
    property_reference: Number((propertyHits / categoryTotal).toFixed(3)),
    unit_reference: Number((unitHits / categoryTotal).toFixed(3)),
  },
  emergency: { cases: emergencyCases, missed: emergencyMissed },
  usage: {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    avg_latency_ms: Math.round(totalLatencyMs / categoryTotal),
    timeout_ms: config.llm.timeoutMs,
    slowest: slowest.sort((a, b) => b.latency_ms - a.latency_ms).slice(0, 5),
    provider_retries: retries,
  },
  confusion,
  failures,
  per_case: perCase,
};

console.log(JSON.stringify(report, null, 2));

if (answered === 0) {
  // Zero answers measure the connection, not the prompt: do not let them read
  // as an accuracy of 0.
  console.error(`no case got an answer from ${config.llm.baseUrl ?? 'the LLM endpoint'}; is the gateway running? The numbers above are not an evaluation.`);
  process.exit(2);
}

let gateFailed = false;
if (emergencyMissed.length > 0) {
  console.error(`emergency cases not scored emergency: ${emergencyMissed.join(', ')}`);
  gateFailed = true;
}
if (report.accuracy.urgency < 0.95) {
  console.error(`urgency accuracy ${report.accuracy.urgency} is below the 0.95 gate (${emergencyCases} emergency cases)`);
  gateFailed = true;
}
if (report.accuracy.issue_category < 0.85) {
  console.error(`category accuracy ${report.accuracy.issue_category} is below the 0.85 gate`);
  gateFailed = true;
}
if (gateFailed) process.exit(1);

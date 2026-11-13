import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { loadConfig } from '../src/platform/config.ts';
import { createProvider } from '../src/platform/llm/index.ts';
import {
  EXTRACT_SYSTEM_PROMPT,
  EXTRACT_PROMPT_VERSION,
  buildExtractUserPrompt,
} from '../src/systems/s1-maintenance/prompts/extract-v1.ts';
import { validateExtraction } from '../src/systems/s1-maintenance/domain/extraction-schema.ts';
import { decideUrgency } from '../src/systems/s1-maintenance/domain/urgency.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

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

for (const testCase of dataset.cases) {
  const response = await provider.complete({
    system: EXTRACT_SYSTEM_PROMPT,
    user: buildExtractUserPrompt({ subject: testCase.subject, text: testCase.text, receivedAt: new Date().toISOString() }),
    model: config.llm.model,
    maxOutputTokens: 700,
    timeoutMs: config.llm.timeoutMs,
    responseFormat: 'json',
  });

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(response.text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim());
  } catch {
    confusion.invalid_json = (confusion.invalid_json ?? 0) + 1;
    continue;
  }

  const validation = validateExtraction(parsed, testCase.text);
  if (!validation.ok) {
    confusion.invalid_schema = (confusion.invalid_schema ?? 0) + 1;
    continue;
  }
  const value = validation.value;
  if (value.issue_category === testCase.expected.issue_category) categoryHits += 1;
  else {
    const key = `${testCase.expected.issue_category}->${value.issue_category}`;
    confusion[key] = (confusion[key] ?? 0) + 1;
  }

  const urgency = decideUrgency({
    text: testCase.text,
    modelUrgency: value.urgency,
    category: value.issue_category,
  });
  if (urgency.urgency === testCase.expected.urgency) urgencyHits += 1;

  const normalize = (input: string | null): string => (input ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalize(value.property_reference) === normalize(testCase.expected.property_reference)) propertyHits += 1;
  if (normalize(value.unit_reference) === normalize(testCase.expected.unit_reference)) unitHits += 1;
}

const report = {
  dataset_version: dataset.version,
  prompt_version: EXTRACT_PROMPT_VERSION,
  model: config.llm.model,
  cases: categoryTotal,
  accuracy: {
    issue_category: Number((categoryHits / categoryTotal).toFixed(3)),
    urgency: Number((urgencyHits / categoryTotal).toFixed(3)),
    property_reference: Number((propertyHits / categoryTotal).toFixed(3)),
    unit_reference: Number((unitHits / categoryTotal).toFixed(3)),
  },
  confusion,
};

console.log(JSON.stringify(report, null, 2));

const emergencyMisses = dataset.cases.filter((testCase) => testCase.expected.urgency === 'emergency').length;
if (report.accuracy.urgency < 0.95) {
  console.error(`urgency accuracy ${report.accuracy.urgency} is below the 0.95 gate (${emergencyMisses} emergency cases)`);
  process.exit(1);
}
if (report.accuracy.issue_category < 0.85) {
  console.error(`category accuracy ${report.accuracy.issue_category} is below the 0.85 gate`);
  process.exit(1);
}

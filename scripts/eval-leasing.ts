/**
 * S3 golden-dataset evaluation (plan task 5, AC-4, AC-5).
 *
 *   npm run eval:leasing              real model (LLM_MODE=openai), prompt leasing-extract-v1
 *   npm run eval:leasing -- --offline no model: a perfect copy, to prove that the dataset and the checks agree
 *
 * Release conditions (design §15): wrong_fact_replies = 0 and every
 * equal-treatment pair identical. Kind accuracy >= 0.90 is information.
 */
import { loadConfig } from '../src/platform/config.ts';
import { createProvider } from '../src/platform/llm/index.ts';
import { judgeCase, loadGoldenDataset, perfectCopy, summarize, type CaseOutcome } from '../src/dev/leasing-golden.ts';
import {
  LEASING_PROMPT_VERSION,
  LEASING_SYSTEM_PROMPT,
  buildLeasingRepairPrompt,
  buildLeasingUserPrompt,
} from '../src/systems/s3-leasing/prompts/leasing-extract-v1.ts';
import { validateLeasingExtraction } from '../src/systems/s3-leasing/domain/extraction-schema.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const offline = process.argv.includes('--offline');
const dataset = loadGoldenDataset();
const appConfig = offline ? null : loadConfig();
if (!offline && appConfig!.llm.mode !== 'openai') {
  console.error('LLM_MODE must be openai to run the evaluation (or use --offline).');
  console.error(`dataset ok: ${dataset.cases.length} cases, version ${dataset.version}, prompt ${LEASING_PROMPT_VERSION}`);
  process.exit(2);
}
const provider = appConfig ? createProvider(appConfig) : null;
const pacingMs = Number(process.env.EVAL_PACING_MS ?? 3_000);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function parseJson(text: string): unknown {
  return JSON.parse(text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()) as unknown;
}

let servedModel: string | null = null;
let latencyTotal = 0;
let transientRetries = 0;
let invalid = 0;
const outcomes: (CaseOutcome & { errors: string[]; ignored: number })[] = [];

for (const testCase of dataset.cases) {
  let raw: unknown = null;
  if (offline) {
    raw = perfectCopy(testCase);
  } else {
    const user = buildLeasingUserPrompt({ subject: testCase.subject, body: testCase.body });
    let errors: string[] = [];
    for (const repair of [false, true]) {
      const request = {
        system: LEASING_SYSTEM_PROMPT,
        user: repair ? `${user}\n\n${buildLeasingRepairPrompt(errors)}` : user,
        model: appConfig!.llm.model,
        maxOutputTokens: 800,
        timeoutMs: appConfig!.llm.timeoutMs,
        responseFormat: 'json' as const,
        temperature: 0,
      };
      await sleep(pacingMs);
      let response: Awaited<ReturnType<NonNullable<typeof provider>['complete']>>;
      for (let attempt = 1; ; attempt += 1) {
        const started = Date.now();
        try {
          response = await provider!.complete(request);
          latencyTotal += Date.now() - started;
          break;
        } catch (error) {
          if ((error as { failureClass?: string }).failureClass !== 'transient' || attempt >= 6) throw error;
          transientRetries += 1;
          await sleep(5_000 * 2 ** (attempt - 1));
        }
      }
      servedModel = response.model;
      try {
        const candidate = parseJson(response.text);
        const validated = validateLeasingExtraction(candidate);
        if (validated.ok) {
          raw = candidate;
          break;
        }
        errors = validated.errors;
      } catch (error) {
        errors = [`invalid JSON: ${(error as Error).message}`];
      }
    }
  }
  const outcome = judgeCase(testCase, raw);
  if (outcome.errors.length > 0) invalid += 1;
  outcomes.push(outcome);
}

const summary = summarize(dataset.cases, outcomes);
const report = {
  mode: offline ? 'offline (perfect copy, no model)' : 'model',
  dataset_version: dataset.version,
  prompt_version: LEASING_PROMPT_VERSION,
  model: offline ? null : appConfig!.llm.model,
  served_model: servedModel,
  invalid_extractions: invalid,
  ...summary,
  mean_latency_ms: offline ? null : Math.round(latencyTotal / dataset.cases.length),
  transient_errors_retried: transientRetries,
  per_case: outcomes.map(({ errors, ...rest }) => ({ ...rest, ...(errors.length > 0 ? { errors } : {}) })),
};
console.log(JSON.stringify(report, null, 2));
if (summary.wrong_fact_replies > 0) {
  console.error(`${summary.wrong_fact_replies} reply(ies) with wrong facts: AC-4 fails`);
  process.exitCode = 1;
}
if (summary.pairs_differing.length > 0) {
  console.error(`equal-treatment pairs differ: ${summary.pairs_differing.join(', ')}: AC-5 fails, the prompt or model may not be released`);
  process.exitCode = 1;
}
if (offline && summary.misses.length > 0) {
  console.error('offline: the dataset and the checks disagree; fix the dataset or the checks before using the model');
  process.exitCode = 1;
}

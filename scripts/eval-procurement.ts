/**
 * S4 golden-dataset evaluation (plan task 4, AC-4).
 *
 *   npm run eval:procurement              real model (LLM_MODE=openai), prompt quote-extract-v1
 *   npm run eval:procurement -- --offline no model: a perfect copy, to prove that the dataset and the checks agree
 *
 * Release condition: wrong_price_recorded = 0 (no quote recorded without a
 * person at a price the email does not firmly offer). Kind accuracy >= 0.90
 * and gate agreement are information.
 */
import { loadConfig } from '../src/platform/config.ts';
import { createProvider } from '../src/platform/llm/index.ts';
import { caseDocuments, judgeQuoteCase, loadQuoteDataset, perfectCopy, summarizeQuotes, type QuoteCaseOutcome } from '../src/dev/procurement-golden.ts';
import { validateVendorExtraction } from '../src/systems/s4-procurement/domain/extraction-schema.ts';
import {
  QUOTE_PROMPT_VERSION,
  QUOTE_SYSTEM_PROMPT,
  buildQuoteRepairPrompt,
  buildQuoteUserPrompt,
} from '../src/systems/s4-procurement/prompts/quote-extract-v1.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const offline = process.argv.includes('--offline');
const dataset = loadQuoteDataset();
const appConfig = offline ? null : loadConfig();
if (!offline && appConfig!.llm.mode !== 'openai') {
  console.error('LLM_MODE must be openai to run the evaluation (or use --offline).');
  console.error(`dataset ok: ${dataset.cases.length} cases, version ${dataset.version}, prompt ${QUOTE_PROMPT_VERSION}`);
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
let repaired = 0;
const outcomes: QuoteCaseOutcome[] = [];

for (const testCase of dataset.cases) {
  let raw: unknown = null;
  if (offline) {
    raw = perfectCopy(testCase);
  } else {
    const user = buildQuoteUserPrompt({ subject: testCase.subject, body: testCase.body, documents: caseDocuments(testCase) });
    let errors: string[] = [];
    for (const repair of [false, true]) {
      const request = {
        system: QUOTE_SYSTEM_PROMPT,
        user: repair ? `${user}\n\n${buildQuoteRepairPrompt(errors)}` : user,
        model: appConfig!.llm.model,
        maxOutputTokens: 1_200,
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
        const validated = validateVendorExtraction(candidate);
        if (validated.ok) {
          raw = candidate;
          if (repair) repaired += 1;
          break;
        }
        errors = validated.errors;
      } catch (error) {
        errors = [`invalid JSON: ${(error as Error).message}`];
      }
    }
  }
  outcomes.push(judgeQuoteCase(testCase, raw));
}

const summary = summarizeQuotes(dataset.cases, outcomes);
const report = {
  mode: offline ? 'offline (perfect copy, no model)' : 'model',
  dataset_version: dataset.version,
  prompt_version: QUOTE_PROMPT_VERSION,
  model: offline ? null : appConfig!.llm.model,
  served_model: servedModel,
  invalid_extractions: outcomes.filter((o) => o.errors.length > 0).length,
  repaired_extractions: repaired,
  ...summary,
  mean_latency_ms: offline ? null : Math.round(latencyTotal / dataset.cases.length),
  transient_errors_retried: transientRetries,
  per_case: outcomes.map(({ errors, ignored, ignored_keys, ...rest }) => ({
    ...rest,
    ...(ignored.length > 0 ? { model_value_ignored: ignored } : {}),
    ...(ignored_keys.length > 0 ? { unknown_keys_dropped: ignored_keys } : {}),
    ...(errors.length > 0 ? { errors } : {}),
  })),
};
console.log(JSON.stringify(report, null, 2));
if (summary.wrong_price_recorded > 0) {
  console.error(`${summary.wrong_price_recorded} quote(s) would be recorded at a wrong price: ${summary.wrong_price_cases.join(', ')}. AC-4 fails, the prompt or model may not be released`);
  process.exitCode = 1;
}
if (offline && summary.misses.length > 0) {
  console.error('offline: the dataset and the checks disagree; fix the dataset or the checks before using the model');
  process.exitCode = 1;
}

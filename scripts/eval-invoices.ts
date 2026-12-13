/**
 * S2 golden-dataset evaluation (plan task 4, AC-7).
 *
 *   npm run eval:invoices              real model (LLM_MODE=openai), prompt invoice-extract-v1
 *   npm run eval:invoices -- --offline no model: a perfect copy of what is printed, to prove
 *                                      that the dataset and the checks agree
 *
 * Each case is rendered to a PDF (or an email body), read with the same code
 * as production (unpdf), extracted, then judged by the same deterministic
 * checks in a fixed world (see the dataset's note). The number that matters
 * is `silent_wrong_matches`: invoices the gate would match although the
 * reading is wrong or the expected outcome is a review. It must be 0.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { loadConfig } from '../src/platform/config.ts';
import { createProvider } from '../src/platform/llm/index.ts';
import { parseCsv } from '../src/shared/csv.ts';
import { renderInvoice, type InvoiceSpec } from '../src/dev/invoice-render.ts';
import { readBodyText, readPdfText } from '../src/platform/documents/pdf-text.ts';
import { parseS2Config } from '../src/systems/s2-invoices/domain/config.ts';
import {
  evaluateChecks,
  fieldsFromExtraction,
  gate,
  type InvoiceFacts,
  type VendorRef,
  type WorkOrderRow,
} from '../src/systems/s2-invoices/domain/checks.ts';
import { validateInvoiceExtraction, type InvoiceExtraction } from '../src/systems/s2-invoices/domain/extraction-schema.ts';
import { normalizeVendorName } from '../src/shared/vendor-name.ts';
import { findMrReferences, normalizeInvoiceNumber } from '../src/systems/s2-invoices/domain/normalize.ts';
import {
  INVOICE_PROMPT_VERSION,
  INVOICE_SYSTEM_PROMPT,
  buildInvoiceRepairPrompt,
  buildInvoiceUserPrompt,
} from '../src/systems/s2-invoices/prompts/invoice-extract-v1.ts';
import { mrSearchText } from '../src/systems/s2-invoices/steps/check.ts';

try {
  process.loadEnvFile();
} catch {
  // No .env file: rely on the real environment.
}

const ROOT = path.resolve(import.meta.dirname, '..');
const offline = process.argv.includes('--offline');

const CaseSchema = z.object({
  id: z.string(),
  tags: z.array(z.string()),
  subject: z.string().optional(),
  spec: z.record(z.string(), z.unknown()),
  expected: z.object({
    document_type: z.string(),
    vendor_name: z.string().optional(),
    invoice_number: z.string().optional(),
    invoice_date: z.string().optional(),
    total_minor: z.number().optional(),
    currency: z.string().optional(),
    mr_references: z.array(z.string()).optional(),
    gate: z.string(),
  }),
});
const dataset = z
  .object({ version: z.number(), cases: z.array(CaseSchema).min(20) })
  .parse(JSON.parse(await readFile(path.join(ROOT, 'fixtures/golden/invoices.json'), 'utf8')));

const config = parseS2Config({ inbound_addresses: ['eval@example.com'] });
const vendorRows = parseCsv(await readFile(path.join(ROOT, 'fixtures/vendors-example.csv'), 'utf8')).slice(1);
const vendors: VendorRef[] = vendorRows.map((row) => {
  const name = row.fields[0]!;
  const aliases = (row.fields[1] ?? '').split(';').map((alias) => alias.trim()).filter(Boolean);
  return { id: name, name, names: [normalizeVendorName(name), ...aliases.map(normalizeVendorName)] };
});

/** The fixed world of the dataset note: every MR is a completed work order of the invoice's vendor. */
function world(vendorName: string | null, references: string[]): InvoiceFacts {
  const vendor = vendorName ? vendors.find((v) => v.names.includes(normalizeVendorName(vendorName))) ?? null : null;
  const workOrder: WorkOrderRow | null =
    references.length === 1
      ? {
          request_id: 's1req_eval',
          reference_code: references[0]!,
          request_status: 'closed',
          request_opened_at: new Date('2026-11-01T00:00:00Z'),
          property_id: null,
          property_label: 'Harbour View Apartments',
          unit_reference: '4B',
          work_order_id: `wo_${references[0]}`,
          work_order_status: 'completed',
          assignee_type: 'vendor',
          assignee_ref: vendor?.name ?? 'Budi Plumbing',
          work_order_completed_at: new Date('2026-11-08T00:00:00Z'),
        }
      : null;
  return {
    vendorByEmail: null,
    vendorByName: vendor,
    vendorChosen: null,
    sameChecksumOf: null,
    exactDuplicateOf: null,
    sameNumberOtherTotal: [],
    sameTotalNearDate: [],
    workOrder,
    workOrderHeldBy: null,
    requestOpenedDate: workOrder ? '2026-11-01' : null,
    today: '2026-11-19',
  };
}

function perfectCopy(spec: InvoiceSpec, documentType: string, text: string): InvoiceExtraction {
  return {
    document_type: documentType as InvoiceExtraction['document_type'],
    vendor_name: spec.vendor,
    invoice_number: spec.number,
    invoice_date_as_written: spec.date,
    due_date_as_written: spec.dueDate ?? null,
    currency_as_written: (spec.currencyPrefix ?? '$').trim() || null,
    amounts_as_written: { subtotal: spec.subtotal ?? null, tax: spec.tax ?? null, total: spec.total },
    lines: spec.lines.map((line) => ({ description: line.description, quantity: line.quantity ?? null, unit_price: line.unitPrice ?? null, amount: line.amount })),
    work_order_references: findMrReferences(text),
    property_reference: null,
    confidence: {},
  };
}

function parseJson(text: string): unknown {
  return JSON.parse(text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()) as unknown;
}

const appConfig = offline ? null : loadConfig();
if (!offline && appConfig!.llm.mode !== 'openai') {
  console.error('LLM_MODE must be openai to run the evaluation (or use --offline).');
  console.error(`dataset ok: ${dataset.cases.length} cases, version ${dataset.version}, prompt ${INVOICE_PROMPT_VERSION}`);
  process.exit(2);
}
const provider = appConfig ? createProvider(appConfig) : null;

type Score = { hits: number; total: number };
const fields = ['document_type', 'vendor_name', 'invoice_number', 'invoice_date', 'total_minor', 'currency'] as const;
const scores: Record<string, Score> = Object.fromEntries(fields.map((f) => [f, { hits: 0, total: 0 }]));
const perCase: Record<string, unknown>[] = [];
let gateAgreement = 0;
let silentWrong = 0;
let invalid = 0;
let servedModel: string | null = null;
let latencyTotal = 0;
let transientRetries = 0;
const pacingMs = Number(process.env.EVAL_PACING_MS ?? 3_000);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

for (const testCase of dataset.cases) {
  const spec = testCase.spec as unknown as InvoiceSpec;
  const rendered = renderInvoice(spec);
  const read = rendered.pdf ? await readPdfText(rendered.pdf) : readBodyText(rendered.text);
  if (read.status !== 'ok' || !read.text) throw new Error(`${testCase.id}: the rendered document is not readable (${read.status})`);
  const source = rendered.pdf ? 'pdf' : 'email_body';
  const searchText = mrSearchText(read.text, {
    subject: testCase.subject ?? 'Invoice attached',
    text: rendered.pdf ? 'Please find our invoice attached.' : rendered.text,
    pdf_count: rendered.pdf ? 1 : 0,
    document: rendered.pdf ? { kind: 'pdf', filename: 'invoice.pdf', mimeType: 'application/pdf', bytes: 0, checksum: '', stored: null } : { kind: 'email_body' },
  });

  let extraction: InvoiceExtraction | null = null;
  let errors: string[] = [];
  if (offline) {
    extraction = perfectCopy(spec, testCase.expected.document_type, searchText);
  } else {
    const user = buildInvoiceUserPrompt({ subject: testCase.subject ?? 'Invoice attached', documentText: read.text, source });
    for (const prompt of [user, null]) {
      const request = {
        system: INVOICE_SYSTEM_PROMPT,
        user: prompt ?? `${user}\n\n${buildInvoiceRepairPrompt(errors)}`,
        model: appConfig!.llm.model,
        maxOutputTokens: 1500,
        timeoutMs: appConfig!.llm.timeoutMs,
        responseFormat: 'json' as const,
        temperature: 0,
      };
      // The provider behind the gateway limits requests per account (a 429 on
      // 19 November 2026). Pace the calls and back off on a transient error,
      // as the worker does in production, and count each retry.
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
        const result = validateInvoiceExtraction(parseJson(response.text));
        if (result.ok) {
          extraction = result.value;
          break;
        }
        errors = result.errors;
      } catch (error) {
        errors = [`invalid JSON: ${(error as Error).message}`];
      }
    }
  }
  if (!extraction) invalid += 1;

  const parsed = extraction ? fieldsFromExtraction(extraction, searchText, config) : null;
  const facts = world(parsed?.vendorNameRaw ?? null, parsed?.mrReferences ?? []);
  const evaluation = evaluateChecks({ textStatus: 'ok', sourceText: read.text, extractionValid: parsed !== null, fields: parsed, facts, config });
  const decision = gate(evaluation.results, facts);
  const label = decision.kind === 'review' ? `review:${[...decision.reasons].sort().join('+')}` : decision.kind;

  const got: Record<string, string | number | null> = {
    document_type: extraction?.document_type ?? null,
    vendor_name: parsed?.vendorNameRaw ? normalizeVendorName(parsed.vendorNameRaw) : null,
    invoice_number: parsed?.invoiceNumberNormalized ?? null,
    invoice_date: parsed?.invoiceDate ?? null,
    total_minor: parsed?.totalMinor ?? null,
    currency: parsed?.currency ?? null,
  };
  const expected: Record<string, string | number | null | undefined> = {
    document_type: testCase.expected.document_type,
    vendor_name: testCase.expected.vendor_name ? normalizeVendorName(testCase.expected.vendor_name) : undefined,
    invoice_number: testCase.expected.invoice_number ? normalizeInvoiceNumber(testCase.expected.invoice_number) : undefined,
    invoice_date: testCase.expected.invoice_date,
    total_minor: testCase.expected.total_minor,
    currency: testCase.expected.currency,
  };
  const wrong: string[] = [];
  for (const field of fields) {
    if (expected[field] === undefined) continue;
    scores[field]!.total += 1;
    if (got[field] === expected[field]) scores[field]!.hits += 1;
    else wrong.push(field);
  }
  const gateOk = label === testCase.expected.gate;
  if (gateOk) gateAgreement += 1;
  const silent = decision.kind === 'match' && (testCase.expected.gate !== 'match' || wrong.length > 0);
  if (silent) silentWrong += 1;
  perCase.push({ id: testCase.id, gate: label, expected_gate: testCase.expected.gate, gate_ok: gateOk, wrong_fields: wrong, silent_wrong_match: silent, ...(errors.length > 0 && !extraction ? { errors } : {}) });
}

const accuracy = Object.fromEntries(fields.map((field) => [field, scores[field]!.total === 0 ? null : Number((scores[field]!.hits / scores[field]!.total).toFixed(3))]));
const report = {
  mode: offline ? 'offline (perfect copy, no model)' : 'model',
  dataset_version: dataset.version,
  prompt_version: INVOICE_PROMPT_VERSION,
  model: offline ? null : appConfig!.llm.model,
  served_model: servedModel,
  cases: dataset.cases.length,
  invalid_extractions: invalid,
  field_accuracy: accuracy,
  gate_agreement: `${gateAgreement}/${dataset.cases.length}`,
  silent_wrong_matches: silentWrong,
  mean_latency_ms: offline ? null : Math.round(latencyTotal / dataset.cases.length),
  transient_errors_retried: transientRetries,
  per_case: perCase,
};
console.log(JSON.stringify(report, null, 2));
if (silentWrong > 0) {
  console.error(`${silentWrong} silent wrong match(es): AC-7 fails`);
  process.exitCode = 1;
}
if (offline && gateAgreement !== dataset.cases.length) {
  console.error('offline: the dataset and the checks disagree; fix the dataset or the checks before using the model');
  process.exitCode = 1;
}

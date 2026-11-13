export type LlmRequest = {
  system: string;
  user: string;
  model: string;
  maxOutputTokens: number;
  timeoutMs: number;
  responseFormat: 'json';
  /** Sampling temperature. Extraction wants the same answer every time, so 0 when omitted. */
  temperature?: number;
};

export type LlmResponse = {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
};

export interface LlmProvider {
  readonly id: string;
  complete(request: LlmRequest): Promise<LlmResponse>;
}

/** Deterministic provider for tests and offline demos. */
export class FakeLlmProvider implements LlmProvider {
  readonly id = 'fake';
  readonly requests: LlmRequest[] = [];
  private index = 0;
  private readonly responses: string[] | ((request: LlmRequest, callIndex: number) => string);
  private readonly failWith: Error | undefined;

  constructor(
    responses: string[] | ((request: LlmRequest, callIndex: number) => string),
    failWith?: Error,
  ) {
    this.responses = responses;
    this.failWith = failWith;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    if (this.failWith) throw this.failWith;
    const callIndex = this.index;
    this.index += 1;
    const text =
      typeof this.responses === 'function'
        ? this.responses(request, callIndex)
        : (this.responses[callIndex] ?? this.responses[this.responses.length - 1] ?? '{}');
    return {
      text,
      model: request.model,
      inputTokens: 120,
      outputTokens: 80,
      costUsd: 0.0004,
      latencyMs: 5,
    };
  }
}

/** Any OpenAI-compatible chat completions endpoint. */
export class OpenAiCompatProvider implements LlmProvider {
  readonly id = 'openai';
  private readonly options: { baseUrl: string; apiKey: string; pricing?: LlmPricing };

  constructor(options: { baseUrl: string; apiKey: string; pricing?: LlmPricing }) {
    this.options = options;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.options.apiKey}`,
        },
        body: JSON.stringify({
          model: request.model,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
          max_tokens: request.maxOutputTokens,
          // Some OpenAI-compatible gateways stream unless told otherwise, and
          // this provider reads one JSON body, not server-sent events.
          stream: false,
          // `json_object` is the value the OpenAI API accepts; plain `json` is
          // rejected there with a 400.
          response_format: { type: 'json_object' },
          // Without it the provider's default (often 1) applies, and eval v2/v3
          // showed category answers changing between identical runs.
          temperature: request.temperature ?? 0,
        }),
        signal: AbortSignal.timeout(request.timeoutMs),
      });
    } catch (error) {
      const { TransientError, AuthError, PermanentError } = await import('../../shared/errors.ts');
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new TransientError('llm request timed out');
      }
      if (error instanceof Error && /401|403/.test(error.message)) {
        throw new AuthError(`llm auth failed: ${error.message}`);
      }
      if (error instanceof Error) throw new TransientError(`llm transport error: ${error.message}`);
      throw new PermanentError('llm call failed');
    }

    if (!response.ok) {
      const { TransientError, AuthError, PermanentError } = await import('../../shared/errors.ts');
      const body = await response.text().catch(() => '');
      if (response.status === 401 || response.status === 403) {
        throw new AuthError(`llm auth failed (${response.status})`);
      }
      if (response.status === 429 || response.status >= 500) {
        throw new TransientError(`llm unavailable (${response.status}) ${body.slice(0, 200)}`);
      }
      throw new PermanentError(`llm rejected request (${response.status}) ${body.slice(0, 200)}`);
    }

    const payload = (await response.json()) as {
      model?: string;
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = payload.choices?.[0]?.message?.content ?? '';
    const inputTokens = payload.usage?.prompt_tokens ?? 0;
    const outputTokens = payload.usage?.completion_tokens ?? 0;

    return {
      text,
      model: payload.model ?? request.model,
      inputTokens,
      outputTokens,
      costUsd: estimateCostUsd(inputTokens, outputTokens, this.options.pricing),
      latencyMs: Date.now() - started,
    };
  }
}

export type LlmPricing = { inputUsdPerMTok: number; outputUsdPerMTok: number };

/**
 * These defaults are the list price of a small model (gpt-4o-mini). They are
 * NOT pessimistic: a larger model costs many times more, and the monthly budget
 * is enforced against whatever this function returns. When LLM_MODEL changes,
 * LLM_INPUT_USD_PER_MTOK and LLM_OUTPUT_USD_PER_MTOK must change with it.
 */
export const DEFAULT_LLM_PRICING: LlmPricing = { inputUsdPerMTok: 0.15, outputUsdPerMTok: 0.6 };

export function estimateCostUsd(
  inputTokens: number,
  outputTokens: number,
  pricing: LlmPricing = DEFAULT_LLM_PRICING,
): number {
  const usd = (inputTokens * pricing.inputUsdPerMTok + outputTokens * pricing.outputUsdPerMTok) / 1_000_000;
  return Number(usd.toFixed(6));
}

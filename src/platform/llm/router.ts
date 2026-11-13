import { BusinessRuleError } from '../../shared/errors.ts';
import { newId } from '../../shared/ids.ts';
import type { Db } from '../state/db.ts';
import type { TenantContext } from '../tenancy/tenant-context.ts';
import type { LlmProvider, LlmRequest, LlmResponse } from './types.ts';

const DEFAULT_TIMEOUT_MS = 30_000;

export type LlmRouterDeps = {
  db: Db;
  tenant: TenantContext;
  runId: string;
  stepId?: string;
  /** Per-call network timeout; comes from LLM_TIMEOUT_MS. */
  timeoutMs?: number;
};

export type LlmCallStatus = 'ok' | 'error' | 'timeout';

/**
 * Transport + budget + ledger. It knows nothing about maintenance requests.
 * The budget is enforced here, in code, not merely observed
 * (context/rules.md §4.5).
 */
export class LlmRouter {
  private readonly provider: LlmProvider;
  private readonly deps: LlmRouterDeps;

  constructor(
    provider: LlmProvider,
    deps: LlmRouterDeps,
  ) {
    this.provider = provider;
    this.deps = deps;
  }

  get modelId(): string {
    return this.provider.id;
  }

  async call(input: {
    purpose: string;
    system: string;
    user: string;
    model: string;
    maxOutputTokens?: number;
  }): Promise<LlmResponse> {
    await this.assertWithinBudget();

    const request: LlmRequest = {
      system: input.system,
      user: input.user,
      model: input.model,
      maxOutputTokens: input.maxOutputTokens ?? 800,
      timeoutMs: this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      responseFormat: 'json',
    };

    try {
      const response = await this.provider.complete(request);
      await this.record(input.purpose, response, 'ok');
      return response;
    } catch (error) {
      const status: LlmCallStatus =
        error instanceof Error && /timed out|timeout/i.test(error.message) ? 'timeout' : 'error';
      await this.recordFailure(input.purpose, request.model, status);
      throw error;
    }
  }

  private async assertWithinBudget(): Promise<void> {
    const rows = await this.deps.db.query<{ spent: string | null }>(
      `SELECT COALESCE(SUM(cost_usd), 0)::text AS spent
         FROM llm_calls
        WHERE tenant_id = $1 AND created_at >= date_trunc('month', now())`,
      [this.deps.tenant.tenantId],
    );
    const spent = Number(rows[0]?.spent ?? '0');
    if (spent >= this.deps.tenant.limits.monthlyLlmCostUsd) {
      throw new BusinessRuleError(
        `monthly LLM budget exhausted for tenant (spent ${spent.toFixed(4)} USD)`,
        { spent, limit: this.deps.tenant.limits.monthlyLlmCostUsd },
      );
    }
  }

  private async record(purpose: string, response: LlmResponse, status: LlmCallStatus): Promise<void> {
    await this.deps.db.query(
      `INSERT INTO llm_calls (id, tenant_id, run_id, step_id, provider, model, purpose,
                              input_tokens, output_tokens, cost_usd, latency_ms, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        newId('llm'),
        this.deps.tenant.tenantId,
        this.deps.runId,
        this.deps.stepId ?? null,
        this.provider.id,
        response.model,
        purpose,
        response.inputTokens,
        response.outputTokens,
        response.costUsd,
        response.latencyMs,
        status,
      ],
    );
  }

  private async recordFailure(purpose: string, model: string, status: LlmCallStatus): Promise<void> {
    await this.deps.db.query(
      `INSERT INTO llm_calls (id, tenant_id, run_id, step_id, provider, model, purpose,
                              input_tokens, output_tokens, cost_usd, latency_ms, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,0,$8)`,
      [
        newId('llm'),
        this.deps.tenant.tenantId,
        this.deps.runId,
        this.deps.stepId ?? null,
        this.provider.id,
        model,
        purpose,
        status,
      ],
    );
  }
}

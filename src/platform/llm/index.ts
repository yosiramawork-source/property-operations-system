import type { Config } from '../config.ts';
import { FakeLlmProvider, OpenAiCompatProvider, type LlmProvider } from './types.ts';

/**
 * Builds the provider named by configuration. `fake` is only useful with a
 * canned response set (tests, demos); a worker started with LLM_MODE=fake and
 * no responses will fail loudly on the first call, which is intended.
 */
export function createProvider(config: Config, canned?: string[]): LlmProvider {
  if (config.llm.mode === 'openai') {
    if (!config.llm.baseUrl || !config.llm.apiKey) {
      throw new Error('LLM_MODE=openai requires LLM_BASE_URL and LLM_API_KEY');
    }
    return new OpenAiCompatProvider({
      baseUrl: config.llm.baseUrl,
      apiKey: config.llm.apiKey,
      pricing: config.llm.pricing,
    });
  }
  return new FakeLlmProvider(
    canned ?? [],
    canned ? undefined : new Error('LLM_MODE=fake without canned responses cannot process mail'),
  );
}

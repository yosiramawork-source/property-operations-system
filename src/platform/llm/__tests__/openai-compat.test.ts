import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { OpenAiCompatProvider } from '../types.ts';

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

test('openai-compat: asks for a single JSON object, not a stream', async () => {
  let seen: { url?: string; auth?: string; body?: Record<string, unknown> } = {};
  const server = createServer(async (request, response) => {
    seen = {
      url: request.url,
      auth: request.headers.authorization,
      body: JSON.parse(await readBody(request)) as Record<string, unknown>,
    };
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        model: 'served-model',
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 1000, completion_tokens: 100 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const provider = new OpenAiCompatProvider({
      baseUrl: `http://127.0.0.1:${port}/v1/`,
      apiKey: 'test-key',
      pricing: { inputUsdPerMTok: 1, outputUsdPerMTok: 2 },
    });
    const result = await provider.complete({
      system: 'sys',
      user: 'usr',
      model: 'asked-model',
      maxOutputTokens: 700,
      timeoutMs: 5_000,
      responseFormat: 'json',
    });

    assert.equal(seen.url, '/v1/chat/completions');
    assert.equal(seen.auth, 'Bearer test-key');
    assert.equal(seen.body?.stream, false);
    assert.equal(seen.body?.temperature, 0, 'extraction asks for the same answer every time');
    assert.deepEqual(seen.body?.response_format, { type: 'json_object' });
    assert.equal(seen.body?.model, 'asked-model');
    assert.equal(seen.body?.max_tokens, 700);

    assert.equal(result.text, '{"ok":true}');
    assert.equal(result.model, 'served-model');
    assert.equal(result.inputTokens, 1000);
    assert.equal(result.outputTokens, 100);
    assert.equal(result.costUsd, 0.0012);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

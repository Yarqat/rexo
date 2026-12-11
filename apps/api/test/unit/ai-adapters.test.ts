import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAdapter } from '../../src/ai/providers/factory';
import { AiProviderError } from '../../src/ai/providers/errors';
import type { AdapterConfig, GenerateRequest } from '../../src/ai/providers/types';
import type { ProviderKind } from '../../src/ai/providers/catalog';
import { anthropicStream, geminiStream, json, openAiStream, ProviderStub, sse } from './ai-stub';

const KEY = 'sk-test-0123456789abcdef';
let stub: ProviderStub;

beforeAll(async () => {
  stub = new ProviderStub();
  await stub.start();
});
afterAll(async () => {
  await stub.stop();
});
beforeEach(() => stub.reset());

function adapter(kind: ProviderKind, extra: Partial<AdapterConfig> = {}) {
  return createAdapter({ kind, apiKey: KEY, baseUrl: null, publicOnly: false, overrideBaseUrl: stub.url, timeoutMs: 10_000, ...extra });
}

function request(extra: Partial<GenerateRequest> = {}): GenerateRequest & { pieces: string[] } {
  const pieces: string[] = [];
  return {
    model: 'test-model',
    system: { stable: 'STABLE PART', variable: 'VARIABLE PART' },
    user: 'Write a reply.',
    maxOutputTokens: 500,
    onText: (t) => pieces.push(t),
    pieces,
    ...extra,
  };
}

async function failure(promise: Promise<unknown>): Promise<AiProviderError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AiProviderError);
  return error as AiProviderError;
}

describe('OpenAI and OpenAI-compatible providers', () => {
  it('sends a streaming chat completion with the documented shape and no sampling parameters', async () => {
    stub.reply = (_req, res) => sse(res, openAiStream(['Hello ', 'there.'], { usage: { prompt_tokens: 111, completion_tokens: 22 } }));
    const req = request();
    const result = await adapter('openai').generate(req);

    expect(stub.seen).toHaveLength(1);
    const seen = stub.seen[0]!;
    expect(seen.method).toBe('POST');
    expect(seen.url).toBe('/chat/completions');
    expect(seen.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen.body).toEqual({
      model: 'test-model',
      messages: [
        { role: 'system', content: 'STABLE PART\n\nVARIABLE PART' },
        { role: 'user', content: 'Write a reply.' },
      ],
      stream: true,
      max_completion_tokens: 500,
      stream_options: { include_usage: true },
    });
    expect(req.pieces).toEqual(['Hello ', 'there.']);
    expect(result).toEqual({ text: 'Hello there.', inputTokens: 111, outputTokens: 22, estimated: false, stopReason: 'end' });
  });

  it('uses max_tokens and no stream_options where the provider documents them that way', async () => {
    stub.reply = (_req, res) => sse(res, openAiStream(['ok']));
    await adapter('mistral').generate(request());
    expect(stub.seen[0]!.body).toMatchObject({ max_tokens: 500 });
    expect(stub.seen[0]!.body).not.toHaveProperty('max_completion_tokens');
    expect(stub.seen[0]!.body).not.toHaveProperty('stream_options');

    stub.reset();
    await adapter('deepseek').generate(request());
    expect(stub.seen[0]!.body).toMatchObject({ max_tokens: 500, stream_options: { include_usage: true } });

    for (const kind of ['xai', 'groq', 'together', 'openrouter'] as const) {
      stub.reset();
      await adapter(kind).generate(request());
      const body = stub.seen[0]!.body!;
      expect(body.model, kind).toBe('test-model');
      for (const forbidden of ['temperature', 'top_p', 'top_k']) expect(body, `${kind} ${forbidden}`).not.toHaveProperty(forbidden);
    }
  });

  it('sends the Azure key in the api-key header, never as a Bearer token', async () => {
    stub.reply = (_req, res) => sse(res, openAiStream(['ok']));
    await adapter('azure_openai', { overrideBaseUrl: undefined, baseUrl: `${stub.url}/openai/v1/` }).generate(request({ model: 'my-deployment' }));
    const seen = stub.seen[0]!;
    expect(seen.url).toBe('/openai/v1/chat/completions');
    expect(seen.headers['api-key']).toBe(KEY);
    expect(seen.headers.authorization).toBeUndefined();
    expect(seen.body).toMatchObject({ model: 'my-deployment', max_completion_tokens: 500 });
  });

  it('talks to a self-hosted server at its own address, with or without a key', async () => {
    stub.reply = (_req, res) => sse(res, openAiStream(['local']));
    const local = createAdapter({ kind: 'openai_compatible', apiKey: null, baseUrl: `${stub.url}/v1`, publicOnly: false });
    const result = await local.generate(request({ model: 'llama3.1:8b' }));
    expect(stub.seen[0]!.url).toBe('/v1/chat/completions');
    expect(stub.seen[0]!.body).toMatchObject({ model: 'llama3.1:8b', max_tokens: 500 });
    expect(result.text).toBe('local');
  });

  it('estimates usage when the server does not report it', async () => {
    stub.reply = (_req, res) => sse(res, openAiStream(['abcdefgh'], { usage: null }));
    const result = await adapter('openai_compatible', { overrideBaseUrl: undefined, baseUrl: stub.url }).generate(request());
    expect(result.estimated).toBe(true);
    expect(result.outputTokens).toBe(2);
    expect(result.inputTokens).toBeGreaterThan(0);
  });

  it('reports a content filter or refusal as refused, and a length stop as length', async () => {
    stub.reply = (_req, res) => sse(res, openAiStream([''], { finish: 'content_filter' }));
    expect((await adapter('openai').generate(request())).stopReason).toBe('refused');
    stub.reply = (_req, res) => sse(res, openAiStream(['cut'], { finish: 'length' }));
    expect((await adapter('openai').generate(request())).stopReason).toBe('length');
  });

  it('maps errors to plain codes by status, including running out of credit', async () => {
    const cases: Array<[number, unknown, string]> = [
      [401, { error: { message: 'Incorrect API key provided: sk-...', type: 'invalid_request_error', code: 'invalid_api_key' } }, 'bad_key'],
      [403, { error: { message: 'no' } }, 'bad_key'],
      [404, { error: { message: 'The model does not exist', code: 'model_not_found' } }, 'model_not_found'],
      [429, { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } }, 'rate_limited'],
      [429, { error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } }, 'no_credit'],
      [400, { error: { message: 'bad' } }, 'request_rejected'],
      [503, { error: { message: 'overloaded' } }, 'provider_down'],
    ];
    for (const [status, body, code] of cases) {
      stub.reply = (_req, res) => json(res, status, body);
      const error = await failure(adapter('openai').generate(request()));
      expect(error.code, String(status)).toBe(code);
      // The provider's own words never reach the person.
      expect(error.message).not.toMatch(/sk-|quota|Incorrect/);
    }
  });

  it('says the provider is down when nothing answers', async () => {
    const dead = createAdapter({ kind: 'openai_compatible', apiKey: null, baseUrl: 'http://127.0.0.1:1/v1', publicOnly: false, timeoutMs: 3000 });
    expect((await failure(dead.generate(request()))).code).toBe('provider_down');
  });

  it('stops when cancelled', async () => {
    stub.reply = (_req, res) => sse(res, openAiStream(['a', 'b', 'c', 'd', 'e']), 200);
    const controller = new AbortController();
    const req = request({ signal: controller.signal });
    req.onText = () => controller.abort();
    expect((await failure(adapter('openai').generate(req))).code).toBe('cancelled');
  });

  it('refuses private addresses for organisation-owned providers before connecting', async () => {
    const guarded = createAdapter({ kind: 'openai_compatible', apiKey: null, baseUrl: `${stub.url}/v1`, publicOnly: true, timeoutMs: 3000 });
    expect((await failure(guarded.generate(request()))).code).toBe('blocked_address');
    const byName = createAdapter({ kind: 'openai_compatible', apiKey: null, baseUrl: `${stub.url.replace('127.0.0.1', 'localhost')}/v1`, publicOnly: true, timeoutMs: 3000 });
    expect((await failure(byName.listModels())).code).toBe('blocked_address');
    expect(stub.seen).toHaveLength(0);
  });

  it('lists models from a { data } answer and from a bare array', async () => {
    stub.reply = (req, res) => json(res, 200, { object: 'list', data: [{ id: 'b-model' }, { id: 'a-model' }, { id: 'a-model' }] });
    expect(await adapter('openai').listModels()).toEqual(['a-model', 'b-model']);
    expect(stub.seen[0]!.url).toBe('/models');
    expect(stub.seen[0]!.method).toBe('GET');
    stub.reply = (req, res) => json(res, 200, [{ id: 'Qwen/Qwen3.7-Plus', type: 'chat' }]);
    expect(await adapter('together').listModels()).toEqual(['Qwen/Qwen3.7-Plus']);
  });

  it('tests Azure with a tiny request because it has no model list', async () => {
    stub.reply = (_req, res) => sse(res, openAiStream(['OK']));
    const azure = adapter('azure_openai', { overrideBaseUrl: undefined, baseUrl: `${stub.url}/openai/v1/` });
    expect(await azure.listModels()).toBeNull();
    expect(await azure.testConnection('my-deployment')).toEqual({ models: null });
    expect(stub.seen[0]!.body).toMatchObject({ model: 'my-deployment' });
    expect((await failure(azure.testConnection())).code).toBe('model_not_found');
  });
});

describe('Anthropic', () => {
  it('sends only model, max_tokens, system and messages, with the stable part cached', async () => {
    stub.reply = (_req, res) => sse(res, anthropicStream(['Dear ', 'Hana,'], 'end_turn', { input: 300, output: 12, cacheRead: 1000 }));
    const req = request({ model: 'claude-opus-5-5' });
    const result = await adapter('anthropic').generate(req);
    const seen = stub.seen[0]!;
    expect(seen.method).toBe('POST');
    expect(seen.url).toBe('/v1/messages');
    expect(seen.headers['anthropic-version']).toBeTruthy();
    expect(JSON.stringify(seen.headers)).toContain(KEY);
    expect(seen.body).toEqual({
      model: 'claude-opus-5-5',
      max_tokens: 500,
      system: [
        { type: 'text', text: 'STABLE PART', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'VARIABLE PART' },
      ],
      messages: [{ role: 'user', content: 'Write a reply.' }],
      stream: true,
    });
    // Rejected on current models, or not wanted: never sent.
    for (const forbidden of ['temperature', 'top_p', 'top_k', 'thinking', 'budget_tokens']) {
      expect(seen.body, forbidden).not.toHaveProperty(forbidden);
    }
    expect(JSON.stringify(seen.body)).not.toContain('budget_tokens');
    // No assistant prefill: the last message is the person's.
    const messages = seen.body!.messages as Array<{ role: string }>;
    expect(messages.at(-1)!.role).toBe('user');
    expect(req.pieces).toEqual(['Dear ', 'Hana,']);
    expect(result).toEqual({ text: 'Dear Hana,', inputTokens: 1300, outputTokens: 12, estimated: false, stopReason: 'end' });
  });

  it('leaves out the second system block when there is no per-person part', async () => {
    stub.reply = (_req, res) => sse(res, anthropicStream(['x']));
    await adapter('anthropic').generate(request({ system: { stable: 'ONLY', variable: '' } }));
    expect(stub.seen[0]!.body!.system).toEqual([{ type: 'text', text: 'ONLY', cache_control: { type: 'ephemeral' } }]);
  });

  it('reports a refusal stop reason as refused', async () => {
    stub.reply = (_req, res) => sse(res, anthropicStream([], 'refusal'));
    const result = await adapter('anthropic').generate(request());
    expect(result.stopReason).toBe('refused');
    expect(result.text).toBe('');
  });

  it('maps the SDK typed errors to plain codes', async () => {
    const cases: Array<[number, string, string]> = [
      [401, 'authentication_error', 'bad_key'],
      [403, 'permission_error', 'bad_key'],
      [404, 'not_found_error', 'model_not_found'],
      [429, 'rate_limit_error', 'rate_limited'],
      [400, 'invalid_request_error', 'request_rejected'],
      [529, 'overloaded_error', 'provider_down'],
      [500, 'api_error', 'provider_down'],
    ];
    for (const [status, type, code] of cases) {
      stub.reply = (_req, res) => json(res, status, { type: 'error', error: { type, message: `secret detail ${KEY}` } });
      const error = await failure(adapter('anthropic').generate(request()));
      expect(error.code, String(status)).toBe(code);
      expect(error.message).not.toContain(KEY);
    }
  });

  it('lists models and tests the connection with the list', async () => {
    stub.reply = (_req, res) =>
      json(res, 200, {
        data: [
          { type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' },
          { type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', created_at: '2026-01-01T00:00:00Z' },
        ],
        has_more: false,
        first_id: 'claude-opus-5-5',
        last_id: 'claude-haiku-5-5',
      });
    expect(await adapter('anthropic').testConnection()).toEqual({ models: ['claude-opus-5-5', 'claude-haiku-5-5'] });
    expect(stub.seen[0]!.url).toMatch(/^\/v1\/models/);
  });

  it('stops when cancelled', async () => {
    stub.reply = (_req, res) => sse(res, anthropicStream(['a', 'b', 'c', 'd']), 200);
    const controller = new AbortController();
    const req = request({ signal: controller.signal });
    req.onText = () => controller.abort();
    expect((await failure(adapter('anthropic').generate(req))).code).toBe('cancelled');
  });

  it('needs a key', () => {
    expect(() => createAdapter({ kind: 'anthropic', apiKey: null, baseUrl: null, publicOnly: false })).toThrow(AiProviderError);
  });
});

describe('Google Gemini', () => {
  it('streams generateContent with the system instruction and output cap', async () => {
    stub.reply = (_req, res) => sse(res, geminiStream(['Hi ', 'Omar.']));
    const req = request({ model: 'gemini-3.8-flash' });
    const result = await adapter('google').generate(req);
    const seen = stub.seen[0]!;
    expect(seen.method).toBe('POST');
    expect(seen.url).toBe('/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse');
    expect(seen.headers['x-goog-api-key']).toBe(KEY);
    expect(seen.body).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'Write a reply.' }] }],
      systemInstruction: { parts: [{ text: 'STABLE PART\n\nVARIABLE PART' }] },
      generationConfig: { maxOutputTokens: 500 },
    });
    expect(JSON.stringify(seen.body)).not.toMatch(/temperature|topP|topK/);
    expect(req.pieces).toEqual(['Hi ', 'Omar.']);
    expect(result).toEqual({ text: 'Hi Omar.', inputTokens: 90, outputTokens: 30, estimated: false, stopReason: 'end' });
  });

  it('reports a safety stop as refused', async () => {
    stub.reply = (_req, res) => sse(res, geminiStream([''], 'SAFETY'));
    expect((await adapter('google').generate(request())).stopReason).toBe('refused');
  });

  it('maps errors, treating a 400 on the model list as a bad key', async () => {
    stub.reply = (_req, res) => json(res, 400, { error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT' } });
    expect((await failure(adapter('google').listModels())).code).toBe('bad_key');
    stub.reply = (_req, res) => json(res, 404, { error: { code: 404, message: 'models/x is not found', status: 'NOT_FOUND' } });
    expect((await failure(adapter('google').generate(request()))).code).toBe('model_not_found');
    stub.reply = (_req, res) => json(res, 403, { error: { code: 403, message: 'denied', status: 'PERMISSION_DENIED' } });
    expect((await failure(adapter('google').generate(request()))).code).toBe('bad_key');
  });

  it('lists only models that can write text', async () => {
    stub.reply = (_req, res) =>
      json(res, 200, {
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
          { name: 'models/text-embedding-9', supportedGenerationMethods: ['embedContent'] },
        ],
      });
    expect(await adapter('google').listModels()).toEqual(['gemini-3.8-flash']);
    expect(stub.seen[0]!.url).toMatch(/^\/v1beta\/models/);
  });
});

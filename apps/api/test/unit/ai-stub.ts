import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local HTTP server standing in for an AI provider. Tests set `reply` to
 * answer the way the provider documents; every request is recorded. Nothing
 * here ever talks to a real provider.
 */
export interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  /** Parsed JSON body, or null. */
  body: Record<string, unknown> | null;
}

export type Reply = (req: SeenRequest, res: ServerResponse) => void | Promise<void>;

export class ProviderStub {
  private server: Server;
  url = '';
  seen: SeenRequest[] = [];
  reply: Reply = (_req, res) => {
    res.writeHead(404).end();
  };

  constructor() {
    this.server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      req.on('end', () => {
        let body: Record<string, unknown> | null;
        try {
          body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
        } catch {
          body = null;
        }
        const seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
        this.seen.push(seen);
        void this.reply(seen, res);
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  reset(): void {
    this.seen = [];
  }
}

export function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  // retry-after-ms keeps the SDKs' one retry fast in tests.
  res.writeHead(status, { 'content-type': 'application/json', 'retry-after-ms': '1', 'retry-after': '0', ...headers });
  res.end(JSON.stringify(body));
}

/** Server-sent events, the way OpenAI-style and Anthropic streams arrive. */
export async function sse(res: ServerResponse, events: Array<{ event?: string; data: unknown }>, delayMs = 0): Promise<void> {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const e of events) {
    const data = typeof e.data === 'string' ? e.data : JSON.stringify(e.data);
    res.write(`${e.event ? `event: ${e.event}\n` : ''}data: ${data}\n\n`);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  }
  res.end();
}

/** An OpenAI chat-completions stream that writes `pieces`, then optionally a usage chunk. */
export function openAiStream(pieces: string[], options: { finish?: string; usage?: { prompt_tokens: number; completion_tokens: number } | null } = {}) {
  const base = { id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'm' };
  const events: Array<{ data: unknown }> = [{ data: { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] } }];
  for (const piece of pieces) events.push({ data: { ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] } });
  events.push({ data: { ...base, choices: [{ index: 0, delta: {}, finish_reason: options.finish ?? 'stop' }] } });
  if (options.usage !== null) {
    events.push({ data: { ...base, choices: [], usage: { ...(options.usage ?? { prompt_tokens: 120, completion_tokens: 30 }), total_tokens: 150 } } });
  }
  events.push({ data: '[DONE]' });
  return events;
}

/** An Anthropic Messages stream that writes `pieces` and stops with `stopReason`. */
export function anthropicStream(pieces: string[], stopReason = 'end_turn', usage = { input: 200, output: 40, cacheRead: 0 }) {
  return [
    {
      event: 'message_start',
      data: {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: usage.input, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: usage.cacheRead },
        },
      },
    },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
    ...pieces.map((text) => ({ event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })),
    { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
    { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output } } },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ];
}

/** A Gemini streamGenerateContent (alt=sse) stream. */
export function geminiStream(pieces: string[], finishReason = 'STOP', usage = { prompt: 90, candidates: 25, thoughts: 5 }) {
  return pieces.map((text, i) => ({
    data: {
      candidates: [
        {
          content: { role: 'model', parts: [{ text }] },
          ...(i === pieces.length - 1 ? { finishReason } : {}),
          index: 0,
        },
      ],
      ...(i === pieces.length - 1
        ? { usageMetadata: { promptTokenCount: usage.prompt, candidatesTokenCount: usage.candidates, thoughtsTokenCount: usage.thoughts, totalTokenCount: usage.prompt + usage.candidates + usage.thoughts } }
        : {}),
      modelVersion: 'gemini-3.8-flash',
    },
  }));
}

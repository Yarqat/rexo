import type { ApiError } from '../common/errors';
import { log } from '../common/logger';

/** What a container agent answered: its status and parsed JSON body. */
export interface AgentReply<T> {
  status: number;
  body: T;
}

export interface AgentOptions {
  baseUrl: string;
  token: string;
  /** Used in log lines and error messages, e.g. "migration agent". */
  name: string;
  /** Code and sentence for "the agent could not be reached or is not set up". */
  unavailable: () => ApiError;
}

/**
 * Talks to one of the small agents inside the Dovecot or backup container
 * (deployment/dovecot/migration-agent.py, deployment/backup/backup-agent.py):
 * JSON over HTTP on a private network, with a bearer token. The token and
 * request bodies (which hold passwords) are never logged.
 */
export class AgentHttp {
  constructor(private readonly options: AgentOptions) {}

  get configured(): boolean {
    return Boolean(this.options.token);
  }

  /** The error for "not set up or not answering". */
  unavailable(): ApiError {
    return this.options.unavailable();
  }

  async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, timeoutMs = 15_000): Promise<AgentReply<T>> {
    if (!this.configured) throw this.options.unavailable();
    let response: Response;
    try {
      response = await fetch(`${this.options.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      log('warn', `The ${this.options.name} did not answer.`, { path, err });
      throw this.options.unavailable();
    }
    const text = await response.text();
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        log('warn', `The ${this.options.name} sent an answer that is not JSON.`, { path, status: response.status });
        throw this.options.unavailable();
      }
    }
    if (response.status === 401) {
      log('error', `The ${this.options.name} refused the API's token. The tokens in /opt/rexo/.env do not match.`, { path });
      throw this.options.unavailable();
    }
    return { status: response.status, body: parsed as T };
  }
}

/** The `message` of an agent's `{ error: { message } }`, or a fallback. */
export function agentMessage(body: unknown, fallback: string): string {
  const error = (body as { error?: { message?: unknown } } | null)?.error;
  return typeof error?.message === 'string' && error.message ? error.message : fallback;
}

/** The agent's per-field messages, renamed to the API's field names by `rename`. */
export function agentFields(body: unknown, rename: (field: string) => string): Record<string, string> | undefined {
  const fields = (body as { error?: { fields?: unknown } } | null)?.error?.fields;
  if (!fields || typeof fields !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields as Record<string, unknown>)) {
    if (typeof value === 'string') out[rename(key)] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

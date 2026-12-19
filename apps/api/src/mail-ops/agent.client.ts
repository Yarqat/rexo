import { Inject, Injectable } from '@nestjs/common';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';

/** The agent could not be reached or failed; the work can be tried again later. */
export class AgentUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentUnavailable';
  }
}

/** The agent understood the request and refused it (400). */
export class AgentRefused extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AgentRefused';
  }
}

export interface SpooledReport {
  id: string;
  kind: 'dmarc' | 'tlsrpt';
  size: number;
  receivedAt: number;
}

/** One `postqueue -j` object for a held message (fields used by Rexo). */
export interface HeldEntry {
  queue_id: string;
  queue_name: string;
  arrival_time?: number;
  message_size?: number;
  sender?: string;
  recipients?: Array<{ address?: string }>;
}

/** What the agent writes into the relay maps; checked again there. */
export interface AgentRelay {
  /** A sending domain, or "*" for the server-wide relay. */
  match: string;
  host: string;
  port: number;
  tls: 'starttls' | 'tls';
  username: string | null;
  password: string | null;
}

export interface AgentRelayTest {
  ok: boolean;
  stage: 'connect' | 'tls' | 'auth' | 'send' | 'done';
  message: string;
}

const MAX_MESSAGE_BYTES = 11 * 1024 * 1024;

/**
 * The mail-ops agent in the Postfix container (deployment/postfix/mailops-agent.py).
 * Same token as the queue agent; private network only.
 */
@Injectable()
export class MailOpsAgent {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  private async call(
    method: 'GET' | 'PUT' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
    timeoutMs = 10_000,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.config.mailOpsAgentUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.queueAgentToken}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new AgentUnavailable(`The mail-ops agent did not answer (${(err as Error).name}).`);
    }
    if (response.status === 400) {
      const parsed = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      throw new AgentRefused(parsed?.error?.code ?? 'refused', parsed?.error?.message ?? 'The agent refused the request.');
    }
    if (response.status >= 500 || response.status === 401 || response.status === 413) {
      const parsed = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      log('warn', 'The mail-ops agent answered with an error.', { path: path.split('/')[1], status: response.status });
      throw new AgentUnavailable(parsed?.error?.message ?? `The mail-ops agent answered with status ${response.status}.`);
    }
    return response;
  }

  private async json<T>(response: Response): Promise<T> {
    try {
      return (await response.json()) as T;
    } catch {
      throw new AgentUnavailable('The mail-ops agent sent an answer that could not be read.');
    }
  }

  private async bytes(response: Response): Promise<Buffer> {
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > MAX_MESSAGE_BYTES) throw new AgentUnavailable('The message is larger than this server handles.');
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_MESSAGE_BYTES) throw new AgentUnavailable('The message is larger than this server handles.');
    return data;
  }

  async listReports(): Promise<SpooledReport[]> {
    const body = await this.json<unknown>(await this.call('GET', '/reports'));
    return Array.isArray(body) ? (body as SpooledReport[]) : [];
  }

  /** The raw report mail, or null when it is no longer in the spool. */
  async fetchReport(id: string): Promise<Buffer | null> {
    const response = await this.call('GET', `/reports/${encodeURIComponent(id)}`, undefined, 30_000);
    if (response.status === 404) return null;
    return this.bytes(response);
  }

  async deleteReport(id: string): Promise<void> {
    await this.call('DELETE', `/reports/${encodeURIComponent(id)}`);
  }

  async relayHash(): Promise<string | null> {
    const body = await this.json<{ hash?: string | null }>(await this.call('GET', '/relay'));
    return typeof body.hash === 'string' ? body.hash : null;
  }

  async applyRelays(relays: AgentRelay[]): Promise<string> {
    const body = await this.json<{ hash?: string }>(await this.call('PUT', '/relay', { relays }, 30_000));
    return body.hash ?? '';
  }

  async testRelay(input: Omit<AgentRelay, 'match'> & { from: string; to: string }): Promise<AgentRelayTest> {
    // The agent waits up to 20 seconds per SMTP step; leave room for that.
    return this.json<AgentRelayTest>(await this.call('POST', '/relay/test', input, 90_000));
  }

  async listHeld(timeoutMs = 10_000): Promise<HeldEntry[]> {
    const body = await this.json<unknown>(await this.call('GET', '/hold', undefined, timeoutMs));
    return Array.isArray(body) ? (body as HeldEntry[]) : [];
  }

  /** Headers and body of a held message (cut at 1 MB by the agent), or null when it is gone. */
  async fetchHeld(queueId: string): Promise<Buffer | null> {
    const response = await this.call('GET', `/hold/${encodeURIComponent(queueId)}`, undefined, 20_000);
    if (response.status === 404) return null;
    return this.bytes(response);
  }

  /** False when the message was no longer on hold. */
  async releaseHeld(queueId: string): Promise<boolean> {
    const response = await this.call('POST', `/hold/${encodeURIComponent(queueId)}/release`);
    return response.status !== 404;
  }

  /** False when the message was no longer on hold. */
  async deleteHeld(queueId: string): Promise<boolean> {
    const response = await this.call('DELETE', `/hold/${encodeURIComponent(queueId)}`);
    return response.status !== 404;
  }

  async send(from: string, to: string[], message: string): Promise<void> {
    await this.call('POST', '/send', { from, to, message }, 30_000);
  }
}

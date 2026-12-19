/**
 * Address-verification services, each used with the organisation's own
 * account and API key. A provider answers good, risky or bad per address;
 * its own verdict is kept as the detail.
 */

export type Verdict = 'good' | 'risky' | 'bad';

export interface CheckResult {
  result: Verdict;
  detail: string;
}

export type VerificationErrorCode = 'invalid_key' | 'no_credits' | 'rate_limited' | 'unavailable' | 'bad_response';

export class VerificationError extends Error {
  constructor(
    readonly code: VerificationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VerificationError';
  }

  /** Worth trying again later without anyone changing anything. */
  get transient(): boolean {
    return this.code === 'rate_limited' || this.code === 'unavailable';
  }
}

export interface VerificationProvider {
  readonly id: string;
  readonly name: string;
  /** What a check costs, in plain words. */
  readonly pricing: string;
  /** Addresses sent per call when checking a list. */
  readonly batchSize: number;
  checkOne(apiKey: string, email: string): Promise<CheckResult>;
  checkMany(apiKey: string, emails: string[]): Promise<Map<string, CheckResult>>;
  credits(apiKey: string): Promise<number>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

async function getJson(fetcher: FetchLike, provider: string, url: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json', ...(init.headers ?? {}) } });
  } catch {
    // The URL carries the API key, so it is never put into a message or log.
    throw new VerificationError('unavailable', `${provider} could not be reached. Try again in a few minutes.`);
  }
  if (response.status === 429) throw new VerificationError('rate_limited', `${provider} asked to slow down. Try again in a few minutes.`);
  if (response.status >= 500) throw new VerificationError('unavailable', `${provider} is having trouble (status ${response.status}). Try again later.`);
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    if (response.status === 401 || response.status === 403) throw new VerificationError('invalid_key', `${provider} did not accept the API key.`);
    throw new VerificationError('bad_response', `${provider} sent an answer that could not be read (status ${response.status}).`);
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// --- ZeroBounce (https://www.zerobounce.net/docs/) ------------------------------

const ZB_GOOD = new Set(['valid']);
const ZB_RISKY = new Set(['catch-all', 'unknown']);

export function zeroBounceVerdict(status: string, subStatus: string): CheckResult {
  const s = status.toLowerCase();
  const detail = subStatus ? `${s} (${subStatus})` : s;
  if (ZB_GOOD.has(s)) return { result: 'good', detail };
  if (ZB_RISKY.has(s)) return { result: 'risky', detail };
  // invalid, spamtrap, abuse, do_not_mail
  return { result: 'bad', detail };
}

function zeroBounceError(message: string): VerificationError {
  if (/credit/i.test(message)) return new VerificationError('no_credits', 'Your ZeroBounce account has no credits left. Add credits in your ZeroBounce account.');
  if (/api key/i.test(message)) return new VerificationError('invalid_key', 'ZeroBounce did not accept the API key. Check it in your ZeroBounce account.');
  return new VerificationError('bad_response', `ZeroBounce said: ${message.slice(0, 200)}`);
}

export class ZeroBounceProvider implements VerificationProvider {
  readonly id = 'zerobounce';
  readonly name = 'ZeroBounce';
  readonly pricing = 'One ZeroBounce credit per address checked. Addresses ZeroBounce cannot decide ("unknown") are free.';
  readonly batchSize = 200;

  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: FetchLike = fetch,
  ) {}

  async checkOne(apiKey: string, email: string): Promise<CheckResult> {
    const url = `${this.baseUrl}/v2/validate?api_key=${encodeURIComponent(apiKey)}&email=${encodeURIComponent(email)}&ip_address=`;
    const body = record(await getJson(this.fetcher, this.name, url));
    if (typeof body.error === 'string') throw zeroBounceError(body.error);
    if (typeof body.status !== 'string') throw new VerificationError('bad_response', 'ZeroBounce sent an answer without a result.');
    return zeroBounceVerdict(body.status, typeof body.sub_status === 'string' ? body.sub_status : '');
  }

  async checkMany(apiKey: string, emails: string[]): Promise<Map<string, CheckResult>> {
    const body = record(
      await getJson(
        this.fetcher,
        this.name,
        `${this.baseUrl}/v2/validatebatch`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // ZeroBounce wants the timeout as a string; a number is refused.
          body: JSON.stringify({ api_key: apiKey, email_batch: emails.map((e) => ({ email_address: e, ip_address: null })), timeout: '60' }),
        },
        // A full batch can take up to 70 seconds.
        90_000,
      ),
    );
    if (typeof body.error === 'string') throw zeroBounceError(body.error);
    const out = new Map<string, CheckResult>();
    for (const item of Array.isArray(body.email_batch) ? body.email_batch : []) {
      const r = record(item);
      if (typeof r.address === 'string' && typeof r.status === 'string') {
        out.set(r.address.toLowerCase(), zeroBounceVerdict(r.status, typeof r.sub_status === 'string' ? r.sub_status : ''));
      }
    }
    const errors = Array.isArray(body.errors) ? body.errors.map(record) : [];
    if (out.size === 0 && errors.length > 0) {
      const first = errors[0] ?? {};
      throw zeroBounceError(text(first.error) || text(first.message) || 'The batch was refused.');
    }
    return out;
  }

  async credits(apiKey: string): Promise<number> {
    const body = record(await getJson(this.fetcher, this.name, `${this.baseUrl}/v2/getcredits?api_key=${encodeURIComponent(apiKey)}`));
    if (typeof body.error === 'string') throw zeroBounceError(body.error);
    const credits = Number(body.Credits ?? body.credits);
    if (!Number.isFinite(credits)) throw new VerificationError('bad_response', 'ZeroBounce did not report a credit balance.');
    // ZeroBounce reports -1 for a key it does not know.
    if (credits < 0) throw new VerificationError('invalid_key', 'ZeroBounce did not accept the API key. Check it in your ZeroBounce account.');
    return credits;
  }
}

// --- NeverBounce (https://developers.neverbounce.com/) ------------------------

export function neverBounceVerdict(result: string): CheckResult {
  const r = result.toLowerCase();
  if (r === 'valid') return { result: 'good', detail: r };
  if (r === 'catchall' || r === 'unknown') return { result: 'risky', detail: r };
  // invalid, disposable
  return { result: 'bad', detail: r };
}

function neverBounceError(status: string, message: string): VerificationError {
  if (status === 'auth_failure') return new VerificationError('invalid_key', 'NeverBounce did not accept the API key. Check it in your NeverBounce account.');
  if (status === 'throttle_triggered') return new VerificationError('rate_limited', 'NeverBounce asked to slow down. Try again in a few minutes.');
  if (status === 'temp_unavail') return new VerificationError('unavailable', 'NeverBounce is temporarily unavailable. Try again later.');
  if (/credit/i.test(message)) return new VerificationError('no_credits', 'Your NeverBounce account has no credits left. Add credits in your NeverBounce account.');
  return new VerificationError('bad_response', `NeverBounce said: ${(message || status).slice(0, 200)}`);
}

export class NeverBounceProvider implements VerificationProvider {
  readonly id = 'neverbounce';
  readonly name = 'NeverBounce';
  readonly pricing = 'One NeverBounce credit per address checked.';
  readonly batchSize = 25;

  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: FetchLike = fetch,
  ) {}

  async checkOne(apiKey: string, email: string): Promise<CheckResult> {
    const url = `${this.baseUrl}/v4.2/single/check?key=${encodeURIComponent(apiKey)}&email=${encodeURIComponent(email)}`;
    const body = record(await getJson(this.fetcher, this.name, url));
    if (body.status !== 'success') throw neverBounceError(text(body.status), text(body.message));
    if (typeof body.result !== 'string') throw new VerificationError('bad_response', 'NeverBounce sent an answer without a result.');
    return neverBounceVerdict(body.result);
  }

  /** NeverBounce's list jobs work on uploaded files; for a list, addresses are checked one by one, a few at a time. */
  async checkMany(apiKey: string, emails: string[]): Promise<Map<string, CheckResult>> {
    const out = new Map<string, CheckResult>();
    const queue = [...emails];
    const worker = async (): Promise<void> => {
      for (let email = queue.shift(); email; email = queue.shift()) out.set(email, await this.checkOne(apiKey, email));
    };
    await Promise.all([worker(), worker(), worker()]);
    return out;
  }

  async credits(apiKey: string): Promise<number> {
    const body = record(await getJson(this.fetcher, this.name, `${this.baseUrl}/v4.2/account/info?key=${encodeURIComponent(apiKey)}`));
    if (body.status !== 'success') throw neverBounceError(text(body.status), text(body.message));
    const info = record(body.credits_info);
    const credits = Number(info.paid_credits_remaining ?? 0) + Number(info.free_credits_remaining ?? 0);
    if (!Number.isFinite(credits)) throw new VerificationError('bad_response', 'NeverBounce did not report a credit balance.');
    return credits;
  }
}

import { createHmac } from 'node:crypto';
import { request } from 'node:https';
import type { LookupFunction } from 'node:net';
import { BlockedAddressError, checkTarget, type WebhookNetworkPolicy } from './address-policy';

export const WEBHOOK_TIMEOUT_MS = 10_000;
/** Only the start of a reply is read (and kept, trimmed, for the delivery log). */
const MAX_RESPONSE_BYTES = 64 * 1024;
export const MAX_PAYLOAD_BYTES = 256 * 1024;

export interface SendResult {
  ok: boolean;
  statusCode: number | null;
  error: string | null;
}

/** `sha256=<hex>` over `<timestamp>.<body>`. Receivers recompute it with their copy of the secret. */
export function signature(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')}`;
}

/**
 * POSTs one webhook. The host is resolved and checked first; the
 * connection is then pinned to the checked address through `lookup`, so a
 * DNS answer that changes between the check and the connection (DNS
 * rebinding) cannot reach another address. TLS still verifies the
 * certificate against the host name. Redirects are never followed.
 */
export async function sendWebhook(
  policy: WebhookNetworkPolicy,
  targetUrl: string,
  secret: string,
  headers: Record<string, string>,
  body: string,
): Promise<SendResult> {
  if (Buffer.byteLength(body, 'utf8') > MAX_PAYLOAD_BYTES) {
    return { ok: false, statusCode: null, error: 'The event is too large to send.' };
  }
  let target;
  try {
    target = await checkTarget(targetUrl, policy);
  } catch (err) {
    return { ok: false, statusCode: null, error: err instanceof BlockedAddressError ? err.message : 'The address could not be checked.' };
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const pinned: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address: target.address, family: target.family }]);
    else callback(null, target.address, target.family);
  };

  return new Promise<SendResult>((resolve) => {
    let settled = false;
    const finish = (result: SendResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const req = request(
      {
        protocol: 'https:',
        hostname: target.hostname,
        port: target.url.port || 443,
        path: `${target.url.pathname}${target.url.search}`,
        method: 'POST',
        lookup: pinned,
        agent: false,
        minVersion: 'TLSv1.2',
        ...(policy.ca ? { ca: policy.ca } : {}),
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(body, 'utf8')),
          'User-Agent': 'Rexo-Webhooks/1',
          'X-Rexo-Timestamp': String(timestamp),
          'X-Rexo-Signature': signature(secret, timestamp, body),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let received = 0;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) res.destroy();
        });
        const done = (): void => {
          if (status >= 200 && status < 300) finish({ ok: true, statusCode: status, error: null });
          else if (status >= 300 && status < 400) {
            finish({ ok: false, statusCode: status, error: 'The endpoint answered with a redirect, which is not followed. Use the final address.' });
          } else finish({ ok: false, statusCode: status, error: `The endpoint answered with status ${status}.` });
        };
        res.on('end', done);
        res.on('close', done);
        res.on('error', done);
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish({ ok: false, statusCode: null, error: `No answer within ${WEBHOOK_TIMEOUT_MS / 1000} seconds.` });
    }, WEBHOOK_TIMEOUT_MS);
    req.on('error', (err: NodeJS.ErrnoException) => {
      const reason =
        err.code === 'ECONNREFUSED'
          ? 'The endpoint refused the connection.'
          : err.code === 'ENOTFOUND'
            ? 'The endpoint could not be found.'
            : /certificate|self[- ]signed|CERT|SSL|TLS/i.test(`${err.code ?? ''} ${err.message}`)
              ? 'The endpoint\'s security certificate is not valid.'
              : 'The endpoint could not be reached.';
      finish({ ok: false, statusCode: null, error: reason });
    });
    req.end(body);
  });
}

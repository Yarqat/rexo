import type { NextFunction, Request, Response } from 'express';

/** The public events URL of a sending domain's provider (send through). */
export const PROVIDER_EVENTS_PATH_RE = /^\/api\/v1\/public\/campaigns\/provider-events\/[^/]+\/?$/;

/** SendGrid batches up to about 768 kB; nothing a provider sends is larger. */
export const PROVIDER_EVENTS_MAX_BYTES = 1024 * 1024;

export interface RawBodyRequest extends Request {
  rawBody?: Buffer;
  _body?: boolean;
}

/**
 * Reads provider webhook bodies as raw bytes, whatever their content type:
 * SendGrid and MailerSend sign the exact bytes, Amazon SNS posts JSON as
 * text/plain, and some providers post forms. Runs before the JSON parser,
 * which then leaves the request alone (`_body`). Anything larger than the
 * cap is refused with 413 before it is read in full.
 */
export function providerEventsBody(req: RawBodyRequest, res: Response, next: NextFunction): void {
  if (!PROVIDER_EVENTS_PATH_RE.test(req.path) || req.method !== 'POST') return next();
  const declared = Number(req.headers['content-length'] ?? '0');
  if (Number.isFinite(declared) && declared > PROVIDER_EVENTS_MAX_BYTES) {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'The request body is too large.' } });
    req.resume();
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let failed = false;
  req.on('data', (chunk: Buffer) => {
    if (failed) return;
    size += chunk.length;
    if (size > PROVIDER_EVENTS_MAX_BYTES) {
      failed = true;
      res.status(413).json({ error: { code: 'payload_too_large', message: 'The request body is too large.' } });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (failed) return;
    req.rawBody = Buffer.concat(chunks);
    req.body = {};
    req._body = true;
    next();
  });
  req.on('error', () => {
    if (!failed) {
      failed = true;
      if (!res.headersSent) res.status(400).json({ error: { code: 'bad_request', message: 'The request body could not be read.' } });
    }
  });
}

import { randomUUID } from 'node:crypto';
import type { NextFunction, Response } from 'express';
import type { RexoRequest } from '../auth/actor';
import { log } from './logger';

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Gives every request an id (kept from the proxy when it sent a sane one),
 * returns it in `X-Request-Id`, and writes one access-log line when the
 * response ends. Only the path is logged, never the query string or body,
 * so search terms and credentials stay out of the logs.
 */
export function requestMiddleware(req: RexoRequest, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : randomUUID();
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  // API responses hold account data; nothing between us and the browser may keep them.
  res.setHeader('Cache-Control', 'no-store');

  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number((process.hrtime.bigint() - started) / 1000000n);
    log('info', 'request', {
      requestId: id,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms,
      ip: req.ip,
      adminId: req.actor?.adminId,
      via: req.actor?.via,
      mailboxId: req.mailbox?.mailboxId,
    });
  });
  next();
}

import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** Paths that accept plain HTML form posts (app.setup.ts lets them past the JSON-only rule). */
export const PUBLIC_FORM_PATH_RE = /^\/api\/v1\/public\/campaigns\/(subscribe|confirm|unsubscribe)\//;

const LIMIT = 16 * 1024;

/**
 * Reads application/x-www-form-urlencoded bodies for the public campaign
 * pages: a sign-up form on someone's website, the confirm and unsubscribe
 * buttons, and the one-click unsubscribe POST mail providers send (RFC 8058,
 * whose body "List-Unsubscribe=One-Click" carries nothing the token does not
 * already say). Other bodies, multipart included, are read and dropped.
 */
@Injectable()
export class FormBodyMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    // The JSON parser has already read a JSON body; there is nothing left to read.
    if (req.method !== 'POST' || req.readableEnded || req.is('application/json')) return next();
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > LIMIT) {
        failed = true;
        res.status(413).type('text/plain').send('The form is too large.');
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      const text = Buffer.concat(chunks).toString('utf8');
      const body: Record<string, string> = {};
      if (req.is('application/x-www-form-urlencoded')) {
        for (const [key, value] of new URLSearchParams(text)) if (!(key in body)) body[key] = value;
      }
      req.body = body;
      next();
    });
    req.on('error', () => {
      if (!failed) next();
    });
  }
}

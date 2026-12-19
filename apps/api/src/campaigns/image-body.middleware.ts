import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import type { RexoRequest } from '../auth/actor';
import { MAX_IMAGE_BYTES } from './lib/images';

/**
 * The image upload takes the file itself as the body (Content-Type image/...),
 * not JSON: a 2 MB picture would not fit the API's JSON limit, and base64
 * would make it a third bigger. app.setup.ts lets these bodies past the
 * JSON-only rule. Such a request cannot come from a cross-site form (image
 * types need a CORS preflight, which the API never grants), and the CSRF
 * header is still checked as for any other change.
 */
// mail-rules: webmail uploads pictures for designed automatic replies the same way.
export const IMAGE_UPLOAD_PATH_RE = /^\/api\/v1\/(?:campaign-images|internal\/reply-images)\/?$/;
export const IMAGE_BODY_TYPE_RE = /^(image\/[a-z0-9.+-]+|application\/octet-stream)\s*(;|$)/i;

@Injectable()
export class ImageBodyMiddleware implements NestMiddleware {
  use(req: RexoRequest, res: Response, next: NextFunction): void {
    if (req.method !== 'POST' || req.readableEnded || !IMAGE_BODY_TYPE_RE.test(req.headers['content-type'] ?? '')) return next();
    const fail = (status: number, code: string, message: string): void => {
      res.status(status).json({ error: { code, message, requestId: req.requestId } });
    };
    const declared = Number(req.headers['content-length'] ?? '0');
    if (declared > MAX_IMAGE_BYTES) {
      fail(413, 'image_too_large', 'Images can be at most 2 MB. Make it smaller and try again.');
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) {
        failed = true;
        fail(413, 'image_too_large', 'Images can be at most 2 MB. Make it smaller and try again.');
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      req.body = Buffer.concat(chunks);
      next();
    });
    req.on('error', () => {
      if (!failed) {
        failed = true;
        fail(400, 'bad_request', 'The upload did not arrive in full. Try again.');
      }
    });
  }
}

import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Response } from 'express';
import type { RexoRequest } from './auth/actor';
import helmet from 'helmet';
import { PUBLIC_FORM_PATH_RE } from './campaigns/form-body.middleware';
import { IMAGE_BODY_TYPE_RE, IMAGE_UPLOAD_PATH_RE } from './campaigns/image-body.middleware';
import { PROVIDER_EVENTS_PATH_RE, providerEventsBody } from './campaigns/providers/body.middleware';
import { buildOpenApi, OpenApiHolder } from './common/openapi';
import { requestMiddleware } from './common/request.middleware';
import { createValidationPipe } from './common/validation';
import type { AppConfig } from './config/config';

export const GLOBAL_PREFIX = 'api/v1';

function jsonOnly(req: RexoRequest, res: Response, next: NextFunction): void {
  const length = req.headers['content-length'];
  const hasBody = (length !== undefined && length !== '0') || req.headers['transfer-encoding'] !== undefined;
  if (!hasBody || req.is('application/json')) return next();
  // campaigns: sign-up forms on other websites and RFC 8058 one-click
  // unsubscribes are plain form posts. Those routes use no cookies, so a
  // cross-site form gains nothing there (see FormBodyMiddleware).
  if (PUBLIC_FORM_PATH_RE.test(req.path)) return next();
  // campaigns: provider webhooks (send through) come as JSON, text/plain
  // (Amazon SNS) or forms, and are read as raw bytes (providerEventsBody).
  // They carry no cookies and are checked by token and signature.
  if (PROVIDER_EVENTS_PATH_RE.test(req.path)) return next();
  // campaigns: image uploads send the file itself (see ImageBodyMiddleware).
  if (IMAGE_UPLOAD_PATH_RE.test(req.path) && IMAGE_BODY_TYPE_RE.test(req.headers['content-type'] ?? '')) return next();
  res.status(415).json({
    error: {
      code: 'unsupported_media_type',
      message: 'Send the request body as JSON (Content-Type: application/json).',
      requestId: req.requestId,
    },
  });
}

/** Options both `main.ts` and the tests create the app with. */
export const APP_OPTIONS = {
  // Nest's defaults also parse urlencoded forms; only the JSON parser added below is wanted.
  bodyParser: false,
} as const;

/** Everything the HTTP layer needs, shared by `main.ts` and the tests so both run the same app. */
export function configureApp(app: NestExpressApplication, config: AppConfig): void {
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.disable('x-powered-by');
  // Caddy sits in front on the private Docker network; trust its
  // X-Forwarded-For so rate limits and audit rows see the real client address.
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);
  // Weak ETags would let a 304 skip the handlers' fresh data; the API is never cached.
  app.set('etag', false);

  // First, before the body parser: a request that fails to parse must still
  // get a request id, an access-log line and the security headers.
  app.use(requestMiddleware);
  app.use(
    helmet({
      // The API only ever returns JSON, so nothing may be loaded or framed.
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { 'default-src': ["'none'"], 'frame-ancestors': ["'none'"], 'base-uri': ["'none'"], 'form-action': ["'none'"] },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: { maxAge: 31536000, includeSubDomains: false },
      frameguard: { action: 'deny' },
    }),
  );
  // JSON is the only body format. A browser form on another site can post
  // urlencoded or multipart data without a preflight, but not JSON, so this
  // also keeps cross-site forms away from sign-in and setup.
  app.use(jsonOnly);
  // Before the JSON parser: provider webhooks need their exact bytes and may be larger.
  app.use(providerEventsBody);
  app.useBodyParser('json', { limit: '100kb' });
  app.use(cookieParser());
  app.useGlobalPipes(createValidationPipe());
  app.enableShutdownHooks();

  app.get(OpenApiHolder).document = buildOpenApi(app, config.version);
}

import { HttpException } from '@nestjs/common';

export type FieldErrors = Record<string, string>;

/**
 * The one error type the API throws on purpose. The filter turns it into
 * `{ error: { code, message, fields? } }` (CONTRACTS.md section 7).
 */
export class ApiError extends HttpException {
  constructor(
    status: number,
    public readonly code: string,
    message: string,
    public readonly fields?: FieldErrors,
    /** Extra top-level body keys, e.g. `mfaRequired`. */
    public readonly extra?: Record<string, unknown>,
    public readonly headers?: Record<string, string>,
  ) {
    super(message, status);
  }
}

export const badRequest = (code: string, message: string, fields?: FieldErrors): ApiError =>
  new ApiError(400, code, message, fields);

export const validationFailed = (fields: FieldErrors, message?: string): ApiError =>
  new ApiError(
    400,
    'validation_failed',
    message ?? 'Some of the details are not valid. Check the highlighted fields and try again.',
    fields,
  );

export const unauthorized = (
  message = 'You need to sign in to do this.',
  code = 'unauthorized',
): ApiError => new ApiError(401, code, message);

export const forbidden = (
  message = 'Your account is not allowed to do this.',
  code = 'forbidden',
): ApiError => new ApiError(403, code, message);

export const notFound = (what: string): ApiError =>
  new ApiError(404, 'not_found', `${what} was not found. It may have been deleted.`);

export const conflict = (code: string, message: string, fields?: FieldErrors): ApiError =>
  new ApiError(409, code, message, fields);

/** The request is well formed but asks for something this server will not do (yet). */
export const unprocessable = (code: string, message: string, fields?: FieldErrors): ApiError =>
  new ApiError(422, code, message, fields);

export const tooManyRequests =(message: string, retryAfterSeconds: number, code = 'rate_limited'): ApiError =>
  new ApiError(429, code, message, undefined, undefined, {
    'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))),
  });

export const upstreamUnavailable = (code: string, message: string): ApiError =>
  new ApiError(502, code, message);

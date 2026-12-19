import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import type { RexoRequest } from '../auth/actor';
import { ApiError } from './errors';
import { log } from './logger';

const STATUS_CODES: Record<number, { code: string; message: string }> = {
  400: { code: 'bad_request', message: 'The request could not be understood.' },
  401: { code: 'unauthorized', message: 'You need to sign in to do this.' },
  403: { code: 'forbidden', message: 'Your account is not allowed to do this.' },
  404: { code: 'not_found', message: 'This address does not exist.' },
  405: { code: 'method_not_allowed', message: 'This action is not available here.' },
  409: { code: 'conflict', message: 'This conflicts with something that already exists.' },
  413: { code: 'payload_too_large', message: 'The request is too large.' },
  415: { code: 'unsupported_media_type', message: 'Send the request as JSON.' },
  429: { code: 'rate_limited', message: 'Too many requests. Wait a moment and try again.' },
};

interface ErrorBody {
  status: number;
  code: string;
  message: string;
  fields?: Record<string, string>;
  extra?: Record<string, unknown>;
  headers?: Record<string, string>;
}

function describe(exception: unknown): ErrorBody {
  if (exception instanceof ApiError) {
    return {
      status: exception.getStatus(),
      code: exception.code,
      message: exception.message,
      fields: exception.fields,
      extra: exception.extra,
      headers: exception.headers,
    };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const known = STATUS_CODES[status];
    // Nest turns the body parser's SyntaxError into a BadRequestException
    // that keeps the parser's message; that is the only way to recognise it.
    if (status === 400 && /JSON|Unexpected (token|end|non-whitespace)|Expected .* in JSON/i.test(exception.message)) {
      return { status: 400, code: 'invalid_json', message: 'The request body is not valid JSON.' };
    }
    // Nest's own messages ("Cannot GET /x", parser errors) are for developers;
    // callers get the plain sentence for the status instead.
    return {
      status,
      code: known?.code ?? (status >= 500 ? 'internal_error' : 'request_failed'),
      message: known?.message ?? 'The request could not be completed.',
    };
  }
  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    if (exception.code === 'P2002') {
      return { status: 409, code: 'conflict', message: 'Something with these details already exists.' };
    }
    if (exception.code === 'P2025') {
      return { status: 404, code: 'not_found', message: 'This item was not found. It may have been deleted.' };
    }
    if (exception.code === 'P2003') {
      return {
        status: 409,
        code: 'conflict',
        message: 'This cannot be changed because other items still depend on it.',
      };
    }
  }
  // body-parser and friends throw plain errors carrying a status.
  const maybe = exception as { status?: unknown; statusCode?: unknown; type?: unknown };
  const status = typeof maybe?.status === 'number' ? maybe.status : maybe?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    const known = STATUS_CODES[status];
    if (maybe.type === 'entity.parse.failed') {
      return { status: 400, code: 'invalid_json', message: 'The request body is not valid JSON.' };
    }
    return {
      status,
      code: known?.code ?? 'request_failed',
      message: known?.message ?? 'The request could not be completed.',
    };
  }
  return {
    status: 500,
    code: 'internal_error',
    message: 'Something went wrong on the server. Try again, and check the server logs if it keeps happening.',
  };
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<RexoRequest>();
    const res = http.getResponse<Response>();
    const body = describe(exception);

    if (body.status >= 500) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      log('error', 'Request failed.', {
        requestId: req.requestId,
        method: req.method,
        path: req.path,
        status: body.status,
        errorName: err.name,
        errorMessage: err.message,
        stack: err.stack,
      });
    }

    if (res.headersSent) return;
    for (const [name, value] of Object.entries(body.headers ?? {})) res.setHeader(name, value);
    res.status(body.status).json({
      ...(body.extra ?? {}),
      error: {
        code: body.code,
        message: body.message,
        ...(body.fields && Object.keys(body.fields).length ? { fields: body.fields } : {}),
        requestId: req.requestId,
      },
    });
  }
}

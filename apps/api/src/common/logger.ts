import type { LoggerService } from '@nestjs/common';

type Level = 'debug' | 'info' | 'warn' | 'error';

// Keys whose values must never reach a log line, whatever object they sit in.
const SECRET_KEY_RE = /pass(word)?|secret|token|authorization|cookie|csrf|totp|recovery|hash|private|key$/i;

export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'bigint') return value.toString();
  return value;
}

let silent = false;

/** Tests turn logging off so their output stays readable. */
export function setLogSilent(value: boolean): void {
  silent = value;
}

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  if (silent) return;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    msg,
    ...(redact(fields) as Record<string, unknown>),
  });
  if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
}

/** Routes Nest's own messages through the same JSON lines. */
export class JsonLogger implements LoggerService {
  log(message: unknown, context?: string): void {
    log('info', String(message), { context });
  }
  error(message: unknown, stack?: string, context?: string): void {
    log('error', String(message), { context, stack });
  }
  warn(message: unknown, context?: string): void {
    log('warn', String(message), { context });
  }
  debug(message: unknown, context?: string): void {
    if (process.env.REXO_LOG_DEBUG === '1') log('debug', String(message), { context });
  }
  verbose(): void {
    /* not used */
  }
}

import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { sha256 } from '../common/crypto';
import { tooManyRequests } from '../common/errors';
import { clientKey } from '../common/ip';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { RedisService } from '../infra/redis.service';
import { clientIp, type RexoRequest } from './actor';
import { INTERNAL_KEY } from '../internal/internal.guard';
import { AUTH_RATE_KEY, OWN_RATE_KEY } from './decorators';

const WINDOW_SECONDS = 60;

@Injectable()
export class RateLimiter {
  constructor(
    private readonly redis: RedisService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async check(key: string, limit: number, res: Response | null, what: string): Promise<void> {
    let result: { count: number; ttl: number };
    try {
      result = await this.redis.hit(key, WINDOW_SECONDS);
    } catch (err) {
      // If Redis is away the API stays usable; sign-in has its own stricter
      // path that does fail closed (see LoginThrottleService).
      log('warn', 'Rate limit check skipped because Redis did not answer.', { err });
      return;
    }
    if (res && !res.headersSent) {
      res.setHeader('RateLimit-Limit', String(limit));
      res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - result.count)));
      res.setHeader('RateLimit-Reset', String(result.ttl));
    }
    if (result.count > limit) {
      throw tooManyRequests(`Too many requests from ${what}. Wait a moment and try again.`, result.ttl);
    }
  }

  ip(ip: string, res: Response): Promise<void> {
    return this.check(`rl:ip:${sha256(clientKey(ip)).slice(0, 32)}`, this.config.rateLimitIpPerMinute, res, 'this address');
  }

  auth(ip: string): Promise<void> {
    return this.check(
      `rl:auth:${sha256(clientKey(ip)).slice(0, 32)}`,
      this.config.rateLimitAuthPerMinute,
      null,
      'this address',
    );
  }

  token(tokenId: string, res: Response): Promise<void> {
    return this.check(`rl:token:${tokenId}`, this.config.rateLimitTokenPerMinute, res, 'this API token');
  }
}

/** First guard on every route: per-IP limit, stricter on sign-in and setup. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly limiter: RateLimiter,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<RexoRequest>();
    const res = http.getResponse<Response>();
    const targets = [context.getHandler(), context.getClass()];
    // Every webmail user arrives from webmail's one address; InternalGuard
    // limits those calls per mailbox instead.
    if (this.reflector.getAllAndOverride<boolean>(INTERNAL_KEY, targets)) return true;
    // Webhooks from mail providers arrive in bursts from a few shared
    // addresses; such routes count per endpoint themselves (@OwnRateLimit).
    if (this.reflector.getAllAndOverride<boolean>(OWN_RATE_KEY, targets)) return true;
    const ip = clientIp(req);
    await this.limiter.ip(ip, res);
    const strict = this.reflector.getAllAndOverride<boolean>(AUTH_RATE_KEY, targets);
    if (strict) await this.limiter.auth(ip);
    return true;
  }
}

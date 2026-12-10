import { Inject, Injectable } from '@nestjs/common';
import { sha256 } from '../common/crypto';
import { tooManyRequests } from '../common/errors';
import { clientKey } from '../common/ip';
import { type AppConfig, CONFIG } from '../config/config';
import { RedisService } from '../infra/redis.service';

/**
 * Sign-in throttling in Redis. Failures are counted three ways:
 *
 *  - per account and client pair: the normal case, a person mistyping;
 *  - per client across all accounts, at four times the limit: one address
 *    trying many accounts;
 *  - per account across all clients, at four times the limit: a spread-out
 *    attack on one account.
 *
 * A client is an IPv4 address or an IPv6 /64 (see clientKey).
 *
 * The pair and client locks refuse every attempt while they last. The
 * account-wide lock does not: otherwise anyone could keep the real owner
 * out just by sending wrong passwords from a few addresses. Instead, while
 * an account is under that lock, a client that gets its password or code
 * wrong even once is locked out of it, so a spread-out attack gets one
 * guess per address per lockout period, while the right password and code
 * still sign in.
 *
 * Every lock expires by itself, so a legitimate administrator always gets back in.
 */
@Injectable()
export class LoginThrottleService {
  constructor(
    private readonly redis: RedisService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private keys(email: string, ip: string): { pair: string; account: string; ip: string } {
    const e = sha256(email.toLowerCase()).slice(0, 32);
    const i = sha256(clientKey(ip)).slice(0, 32);
    return { pair: `login:pair:${e}:${i}`, account: `login:acct:${e}`, ip: `login:ip:${i}` };
  }

  /** Throws 429 while a lock on this client, or on this client and account together, is active. */
  async assertNotLocked(email: string, ip: string): Promise<void> {
    const k = this.keys(email, ip);
    const ttls = await Promise.all([k.pair, k.ip].map((key) => this.redis.client.ttl(`${key}:lock`)));
    const remaining = Math.max(...ttls);
    if (remaining > 0) throw this.locked(remaining);
  }

  /** Counts a failure and returns true when it caused a lock. */
  async recordFailure(email: string, ip: string): Promise<boolean> {
    const k = this.keys(email, ip);
    const max = this.config.loginMaxFailures;
    const accountLocked = (await this.redis.client.ttl(`${k.account}:lock`)) > 0;
    const limits: Array<[string, number]> = [
      // One failure is enough while the whole account is under attack.
      [k.pair, accountLocked ? 1 : max],
      [k.account, max * 4],
      [k.ip, max * 4],
    ];
    let locked = false;
    for (const [key, limit] of limits) {
      const { count } = await this.redis.hit(`${key}:fail`, this.config.loginWindowSeconds);
      if (count >= limit) {
        await this.redis.client
          .multi()
          .set(`${key}:lock`, '1', 'EX', this.config.loginLockoutSeconds)
          .del(`${key}:fail`)
          .exec();
        locked = true;
      }
    }
    return locked;
  }

  async recordSuccess(email: string, ip: string): Promise<void> {
    const k = this.keys(email, ip);
    await this.redis.client.del(`${k.pair}:fail`);
  }

  locked(retryAfterSeconds: number): Error {
    const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    return tooManyRequests(
      `Too many failed sign-in attempts. Wait ${minutes} minute${minutes === 1 ? '' : 's'} and try again.`,
      retryAfterSeconds,
      'too_many_attempts',
    );
  }
}

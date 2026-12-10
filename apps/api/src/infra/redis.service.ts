import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.client = new Redis(config.redisUrl, {
      // Fail a command quickly instead of queueing forever when Redis is
      // away; callers decide whether that is fatal.
      maxRetriesPerRequest: 2,
      enableOfflineQueue: true,
      connectTimeout: 5000,
      keyPrefix: 'rexo:api:',
    });
    this.client.on('error', (err: Error) => {
      log('warn', 'Redis connection problem.', { err });
    });
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }

  /**
   * Counts one hit in a fixed window. Returns the count so far and the
   * seconds left in the window.
   */
  async hit(key: string, windowSeconds: number): Promise<{ count: number; ttl: number }> {
    const results = await this.client
      .multi()
      .incr(key)
      .expire(key, windowSeconds, 'NX')
      .ttl(key)
      .exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    const ttl = Number(results?.[2]?.[1] ?? windowSeconds);
    return { count, ttl: ttl > 0 ? ttl : windowSeconds };
  }
}

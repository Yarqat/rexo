import Redis from "ioredis";
import { redisUrl } from "./env";

/**
 * One connection for the whole process. Kept on globalThis because Next.js
 * may load this module more than once (per route bundle, and on dev reloads).
 */
const holder = globalThis as typeof globalThis & { __rexoWebmailRedis?: Redis };

export function redis(): Redis {
  if (!holder.__rexoWebmailRedis) {
    const client = new Redis(redisUrl(), {
      // Fail a request quickly with a clear error instead of hanging while Redis is away.
      maxRetriesPerRequest: 2,
      enableOfflineQueue: true,
      connectTimeout: 5000,
    });
    // Without a listener ioredis prints every reconnect attempt as an unhandled error.
    client.on("error", () => {});
    holder.__rexoWebmailRedis = client;
  }
  return holder.__rexoWebmailRedis;
}

/** For tests and shutdown. */
export async function closeRedis(): Promise<void> {
  const client = holder.__rexoWebmailRedis;
  holder.__rexoWebmailRedis = undefined;
  if (client) await client.quit().catch(() => client.disconnect());
}

export const KEY_PREFIX = "rexo:webmail:";

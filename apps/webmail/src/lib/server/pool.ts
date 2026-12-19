/**
 * A small pool of connections per key (one key per signed-in session).
 * A connection serves one request at a time; extra requests wait their turn.
 * Connections nobody has used for a while are closed, so a user who walks
 * away does not keep IMAP connections open on the mail server.
 */

export interface PoolOptions<T> {
  create: (key: string) => Promise<T>;
  destroy: (resource: T) => Promise<void> | void;
  isAlive: (resource: T) => boolean;
  maxPerKey: number;
  idleMs: number;
  /** How long a request waits for a free connection before giving up. */
  acquireTimeoutMs?: number;
}

interface Item<T> {
  resource: T;
  busy: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

interface Waiter<T> {
  resolve: (item: Item<T>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Bucket<T> {
  items: Item<T>[];
  /** Connections being opened right now; they count towards the limit. */
  opening: number;
  waiters: Waiter<T>[];
}

export class PoolTimeoutError extends Error {
  constructor() {
    super("Timed out waiting for a free connection.");
  }
}

export class KeyedPool<T> {
  private readonly buckets = new Map<string, Bucket<T>>();

  constructor(private readonly options: PoolOptions<T>) {}

  /** Runs `fn` with exclusive use of one connection for `key`. */
  async use<R>(key: string, fn: (resource: T) => Promise<R>): Promise<R> {
    const item = await this.acquire(key);
    let broken = false;
    try {
      return await fn(item.resource);
    } catch (err) {
      broken = !this.options.isAlive(item.resource);
      throw err;
    } finally {
      this.release(key, item, broken || !this.options.isAlive(item.resource));
    }
  }

  /** Closes every connection for a key, for example at sign-out. */
  async drain(key: string): Promise<void> {
    const bucket = this.buckets.get(key);
    if (!bucket) return;
    this.buckets.delete(key);
    for (const waiter of bucket.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("The session was closed."));
    }
    await Promise.all(
      bucket.items.map(async (item) => {
        if (item.idleTimer) clearTimeout(item.idleTimer);
        // A busy connection is closed by release() once its request ends.
        if (!item.busy) await this.destroyQuietly(item.resource);
      }),
    );
  }

  async drainAll(): Promise<void> {
    await Promise.all([...this.buckets.keys()].map((key) => this.drain(key)));
  }

  /** Open connections for a key. For tests and diagnostics. */
  size(key: string): number {
    return this.buckets.get(key)?.items.length ?? 0;
  }

  private bucket(key: string): Bucket<T> {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { items: [], opening: 0, waiters: [] };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  private async acquire(key: string): Promise<Item<T>> {
    const bucket = this.bucket(key);

    for (const item of [...bucket.items]) {
      if (item.busy) continue;
      if (item.idleTimer) clearTimeout(item.idleTimer);
      item.idleTimer = null;
      if (this.options.isAlive(item.resource)) {
        item.busy = true;
        return item;
      }
      // The server hung up while the connection sat idle.
      bucket.items.splice(bucket.items.indexOf(item), 1);
      void this.destroyQuietly(item.resource);
    }

    if (bucket.items.length + bucket.opening < this.options.maxPerKey) {
      bucket.opening += 1;
      try {
        const resource = await this.options.create(key);
        const item: Item<T> = { resource, busy: true, idleTimer: null };
        // drain() may have run while we were connecting; the bucket in the map is then a new one.
        this.bucket(key).items.push(item);
        bucket.opening -= 1;
        return item;
      } catch (err) {
        bucket.opening -= 1;
        // Nobody is left to hand a connection to the requests in the queue,
        // so they fail now with the real reason instead of timing out.
        if (bucket.items.length === 0 && bucket.opening === 0) {
          for (const waiter of bucket.waiters.splice(0)) {
            clearTimeout(waiter.timer);
            waiter.reject(err instanceof Error ? err : new Error(String(err)));
          }
        }
        this.cleanup(key);
        throw err;
      }
    }

    return new Promise<Item<T>>((resolve, reject) => {
      const waiter: Waiter<T> = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = bucket.waiters.indexOf(waiter);
          if (index !== -1) bucket.waiters.splice(index, 1);
          reject(new PoolTimeoutError());
        }, this.options.acquireTimeoutMs ?? 30_000),
      };
      bucket.waiters.push(waiter);
    });
  }

  private release(key: string, item: Item<T>, discard: boolean): void {
    const bucket = this.buckets.get(key);
    const owned = bucket?.items.includes(item) ?? false;

    if (!bucket || !owned || discard) {
      // Drained while in use, or broken: close it and let a waiter open a fresh one.
      if (bucket && owned) bucket.items.splice(bucket.items.indexOf(item), 1);
      void this.destroyQuietly(item.resource);
      const waiter = bucket?.waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        this.acquire(key).then(waiter.resolve, waiter.reject);
      }
      this.cleanup(key);
      return;
    }

    const waiter = bucket.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(item);
      return;
    }

    item.busy = false;
    item.idleTimer = setTimeout(() => {
      const index = bucket.items.indexOf(item);
      if (index !== -1 && !item.busy) {
        bucket.items.splice(index, 1);
        void this.destroyQuietly(item.resource);
        this.cleanup(key);
      }
    }, this.options.idleMs);
    // An idle timer must never be the reason the process stays alive.
    item.idleTimer.unref?.();
  }

  private cleanup(key: string): void {
    const bucket = this.buckets.get(key);
    if (bucket && bucket.items.length === 0 && bucket.opening === 0 && bucket.waiters.length === 0) {
      this.buckets.delete(key);
    }
  }

  private async destroyQuietly(resource: T): Promise<void> {
    try {
      await this.options.destroy(resource);
    } catch {
      // Closing a connection that is already gone is not an error worth reporting.
    }
  }
}

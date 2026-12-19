import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { type DefaultJobOptions, type Job, Queue, type RedisOptions, Worker } from 'bullmq';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';

/** `rexo:<feature>:<job>`, lowercase letters, digits and dashes, e.g. `rexo:campaigns:send`. */
export const JOB_QUEUE_NAME_RE = /^rexo:[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/;

/** Every queue's Redis keys start with this, next to the API's own `rexo:api:` keys. */
export const JOBS_KEY_PREFIX = 'rexo:jobs';

/**
 * Applied to every job unless the caller overrides it when adding the job.
 * Five tries with exponential backoff (10 s, 20 s, 40 s, 80 s) ride out a
 * short outage of whatever the job talks to. Finished jobs are trimmed so
 * Redis does not grow without bound; failed ones are kept longer so an
 * operator can see why.
 */
export const DEFAULT_JOB_OPTIONS: DefaultJobOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600, count: 5000 },
};

export type JobHandler<Data = unknown, Result = unknown> = (job: Job<Data, Result>) => Promise<Result>;

export interface ProcessOptions {
  /** Jobs of this queue run at the same time in this process. Default 1. */
  concurrency?: number;
}

/** How long shutdown waits for running jobs before giving up on them (they are retried later). */
const SHUTDOWN_GRACE_MS = 10_000;

/** ioredis options from a redis:// or rediss:// URL, without a key prefix (BullMQ refuses one). */
export function redisOptionsFromUrl(url: string): RedisOptions {
  const parsed = new URL(url);
  const db = parsed.pathname.replace(/^\//, '');
  return {
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    port: parsed.port ? Number(parsed.port) : 6379,
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    ...(db ? { db: Number(db) } : {}),
    ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
    connectTimeout: 5000,
  };
}

/** BullMQ does not allow ":" in a queue name, so the contract name is stored with dots. */
function bullName(name: string): string {
  if (!JOB_QUEUE_NAME_RE.test(name)) {
    throw new Error(`Queue name "${name}" must look like "rexo:<feature>:<job>" (lowercase letters, digits, dashes).`);
  }
  return name.slice('rexo:'.length).replace(':', '.');
}

/**
 * Background jobs on the API's Redis (BullMQ), run inside the API process.
 *
 * Producers call `queue(name).add(jobName, data, { jobId })`; giving a
 * stable `jobId` makes adding the same work twice a no-op. Consumers call
 * `process(name, handler)` once, typically from `onModuleInit`. Handlers
 * must be idempotent: a job can run again after a crash or a retry.
 */
@Injectable()
export class JobsService implements OnApplicationShutdown {
  private readonly connection: RedisOptions;
  private readonly queues = new Map<string, Queue>();
  private readonly workers = new Map<string, Worker>();
  private closing = false;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.connection = redisOptionsFromUrl(config.redisUrl);
  }

  /** The queue with this name, created on first use. */
  queue<Data = unknown, Result = unknown>(name: string): Queue<Data, Result> {
    if (this.closing) throw new Error('The API is shutting down; no new jobs can be queued.');
    const key = bullName(name);
    let queue = this.queues.get(key);
    if (!queue) {
      queue = new Queue(key, {
        connection: this.connection,
        prefix: JOBS_KEY_PREFIX,
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      });
      queue.on('error', (err: Error) => log('warn', 'Job queue connection problem.', { queue: name, err }));
      this.queues.set(key, queue);
    }
    return queue as unknown as Queue<Data, Result>;
  }

  /**
   * Starts running jobs from this queue in this process. One handler per
   * queue: a second call for the same name is a programming error. A handler
   * that throws fails the attempt; the job is retried with backoff until its
   * attempts run out.
   */
  process<Data = unknown, Result = unknown>(
    name: string,
    handler: JobHandler<Data, Result>,
    options: ProcessOptions = {},
  ): Worker<Data, Result> {
    if (this.closing) throw new Error('The API is shutting down; no new workers can start.');
    const key = bullName(name);
    if (this.workers.has(key)) throw new Error(`Queue "${name}" already has a handler.`);
    const concurrency = options.concurrency ?? 1;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 100) {
      throw new Error('concurrency must be a whole number between 1 and 100.');
    }
    const worker = new Worker<Data, Result>(key, (job) => handler(job), {
      connection: this.connection,
      prefix: JOBS_KEY_PREFIX,
      concurrency,
    });
    worker.on('failed', (job, err) => {
      log('warn', 'A background job failed.', {
        queue: name,
        job: job?.name,
        jobId: job?.id,
        attempt: job?.attemptsMade,
        willRetry: job ? job.attemptsMade < (job.opts.attempts ?? 1) : false,
        err,
      });
    });
    worker.on('error', (err: Error) => log('warn', 'Job worker connection problem.', { queue: name, err }));
    this.workers.set(key, worker as Worker);
    return worker;
  }

  /**
   * Workers stop taking new jobs and get a short grace period to finish the
   * ones they are running; anything still running after that is picked up
   * again (as a stalled job) after the next start.
   */
  async onApplicationShutdown(): Promise<void> {
    this.closing = true;
    const workers = [...this.workers.values()];
    await Promise.all(
      workers.map(async (worker) => {
        let timer: NodeJS.Timeout | undefined;
        const graceful = worker.close().then(() => true);
        const timeout = new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), SHUTDOWN_GRACE_MS);
        });
        const finished = await Promise.race([graceful, timeout]).catch(() => false);
        if (timer) clearTimeout(timer);
        if (!finished) await worker.close(true).catch(() => undefined);
      }),
    );
    await Promise.all([...this.queues.values()].map((q) => q.close().catch(() => undefined)));
    this.workers.clear();
    this.queues.clear();
  }
}

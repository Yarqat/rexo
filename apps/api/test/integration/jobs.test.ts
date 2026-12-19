import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../../src/config/config';
import { DEFAULT_JOB_OPTIONS, JobsService, redisOptionsFromUrl } from '../../src/jobs/jobs.service';
import { nextRedisUrl } from './harness';

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** JobsService against the throwaway Redis the integration run starts. */
describe('background jobs', () => {
  let redisUrl: string;
  let redis: Redis;
  let jobs: JobsService;

  beforeAll(async () => {
    redisUrl = nextRedisUrl();
    redis = new Redis(redisUrl);
    await redis.flushdb();
  });
  afterEach(async () => {
    await jobs.onApplicationShutdown();
  });
  afterAll(async () => {
    await redis.flushdb();
    await redis.quit();
  });

  const start = (): JobsService => {
    jobs = new JobsService({ redisUrl } as AppConfig);
    return jobs;
  };

  it('runs a queued job and keeps its result', async () => {
    start();
    const seen: unknown[] = [];
    jobs.process<{ n: number }, number>('rexo:test:double', async (job) => {
      seen.push(job.data);
      return job.data.n * 2;
    });
    const job = await jobs.queue<{ n: number }, number>('rexo:test:double').add('double', { n: 21 });
    await until(async () => (await job.getState()) === 'completed', 'the job to complete');
    expect(seen).toEqual([{ n: 21 }]);
    const done = await jobs.queue('rexo:test:double').getJob(job.id ?? '');
    expect(done?.returnvalue).toBe(42);
  });

  it('applies the default retries, backoff and retention to every job', async () => {
    start();
    const job = await jobs.queue('rexo:test:defaults').add('x', {});
    expect(job.opts).toMatchObject({
      attempts: DEFAULT_JOB_OPTIONS.attempts,
      backoff: DEFAULT_JOB_OPTIONS.backoff,
      removeOnComplete: DEFAULT_JOB_OPTIONS.removeOnComplete,
      removeOnFail: DEFAULT_JOB_OPTIONS.removeOnFail,
    });
    expect(DEFAULT_JOB_OPTIONS.attempts).toBeGreaterThan(1);
  });

  it('retries a failing job until it succeeds', async () => {
    start();
    let calls = 0;
    jobs.process('rexo:test:flaky', async () => {
      calls += 1;
      if (calls < 3) throw new Error('not yet');
      return 'ok';
    });
    // A short backoff so the test does not wait for the default.
    const job = await jobs.queue('rexo:test:flaky').add('flaky', {}, { backoff: { type: 'fixed', delay: 50 } });
    await until(async () => (await job.getState()) === 'completed', 'the job to complete after retries');
    expect(calls).toBe(3);
  });

  it('marks a job failed once its attempts run out', async () => {
    start();
    jobs.process('rexo:test:broken', async () => {
      throw new Error('always');
    });
    const job = await jobs.queue('rexo:test:broken').add('broken', {}, { attempts: 2, backoff: { type: 'fixed', delay: 20 } });
    await until(async () => (await job.getState()) === 'failed', 'the job to fail');
    const failed = await jobs.queue('rexo:test:broken').getJob(job.id ?? '');
    expect(failed?.attemptsMade).toBe(2);
    expect(failed?.failedReason).toBe('always');
  });

  it('adds a job with the same id only once', async () => {
    start();
    const queue = jobs.queue('rexo:test:dedupe');
    await queue.add('x', { v: 1 }, { jobId: 'same' });
    await queue.add('x', { v: 2 }, { jobId: 'same' });
    expect(await queue.getJobCountByTypes('waiting')).toBe(1);
    expect((await queue.getJob('same'))?.data).toEqual({ v: 1 });
  });

  it('runs up to `concurrency` jobs at once', async () => {
    start();
    let running = 0;
    let peak = 0;
    let finished = 0;
    jobs.process(
      'rexo:test:parallel',
      async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 150));
        running -= 1;
        finished += 1;
      },
      { concurrency: 3 },
    );
    const queue = jobs.queue('rexo:test:parallel');
    await queue.addBulk(Array.from({ length: 6 }, (_, i) => ({ name: 'p', data: { i } })));
    await until(() => finished === 6, 'all six jobs');
    expect(peak).toBe(3);
  });

  it('keeps its keys under rexo:jobs: in Redis', async () => {
    start();
    await jobs.queue('rexo:test:keys').add('x', {});
    const keys = await redis.keys('*test.keys*');
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key.startsWith('rexo:jobs:test.keys:')).toBe(true);
  });

  it('refuses queue names outside rexo:<feature>:<job>, and a second handler for one queue', () => {
    start();
    for (const name of ['campaigns', 'rexo:campaigns', 'other:campaigns:send', 'rexo:Campaigns:send', 'rexo:a:b:c']) {
      expect(() => jobs.queue(name), name).toThrow(/rexo:<feature>:<job>/);
    }
    jobs.process('rexo:test:single', async () => undefined);
    expect(() => jobs.process('rexo:test:single', async () => undefined)).toThrow(/already has a handler/);
    expect(() => jobs.process('rexo:test:zero', async () => undefined, { concurrency: 0 })).toThrow(/concurrency/);
  });

  it('lets a running job finish on shutdown and refuses new work afterwards', async () => {
    start();
    let finished = false;
    let begun = false;
    jobs.process('rexo:test:slow', async () => {
      begun = true;
      await new Promise((r) => setTimeout(r, 300));
      finished = true;
    });
    await jobs.queue('rexo:test:slow').add('slow', {});
    await until(() => begun, 'the job to start');
    await jobs.onApplicationShutdown();
    expect(finished).toBe(true);
    expect(() => jobs.queue('rexo:test:slow')).toThrow(/shutting down/);
  });
});

describe('redisOptionsFromUrl', () => {
  it('reads the contract URL form with a password and no key prefix', () => {
    expect(redisOptionsFromUrl('redis://:p%40ss@redis:6379')).toEqual({ host: 'redis', port: 6379, password: 'p@ss', connectTimeout: 5000 });
    expect(redisOptionsFromUrl('rediss://webmail:pw@127.0.0.1:6380/3')).toEqual({
      host: '127.0.0.1',
      port: 6380,
      username: 'webmail',
      password: 'pw',
      db: 3,
      tls: {},
      connectTimeout: 5000,
    });
  });
});

import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setLogSilent } from '../../src/common/logger';
import { loadConfig } from '../../src/config/config';
import { kibToMb, parseQuotaDump, USAGE_MAX_AGE_MS, UsageService } from '../../src/mailboxes/usage.service';

/** One row as `doveadm -f json quota get -A` prints it: every field is a string. */
const row = (username: string, type: string, value: string, limit = '-'): Record<string, string> => ({
  username,
  'quota name': 'User quota',
  type,
  value,
  limit,
  '%': '0',
});

describe('reading doveadm quota output', () => {
  it('takes STORAGE rows in KiB and ignores MESSAGE rows', () => {
    const usage = parseQuotaDump(
      JSON.stringify([
        row('hana@example.org', 'STORAGE', '2048', '1048576'),
        row('hana@example.org', 'MESSAGE', '311'),
        row('omar@example.org', 'STORAGE', '0', ''),
        row('omar@example.org', 'MESSAGE', '0'),
      ]),
    );
    expect(usage && [...usage]).toEqual([
      ['hana@example.org', 2048],
      ['omar@example.org', 0],
    ]);
  });

  it('lowercases addresses and adds up several quota roots of one mailbox', () => {
    const usage = parseQuotaDump(
      JSON.stringify([row('Hana@Example.ORG', 'STORAGE', '100'), row('hana@example.org', 'storage', '23'), row(' omar@example.org ', 'STORAGE', ' 7 ')]),
    );
    expect(usage?.get('hana@example.org')).toBe(123);
    expect(usage?.get('omar@example.org')).toBe(7);
  });

  it('skips rows that make no sense and keeps the rest', () => {
    const usage = parseQuotaDump(
      JSON.stringify([
        null,
        'text',
        42,
        [],
        {},
        { username: 'a@example.org' },
        { username: 7, type: 'STORAGE', value: '1' },
        { username: 'b@example.org', type: 'STORAGE', value: 12 },
        row('c@example.org', 'STORAGE', '-1'),
        row('d@example.org', 'STORAGE', '1.5'),
        row('e@example.org', 'STORAGE', 'many'),
        row('f@example.org', 'STORAGE', ''),
        row('', 'STORAGE', '5'),
        row('g@example.org', 'STORAGE', '9'.repeat(20)),
        row('ok@example.org', 'STORAGE', '5'),
      ]),
    );
    expect(usage && [...usage]).toEqual([['ok@example.org', 5]]);
  });

  it('accepts an empty list: a server with no mailboxes', () => {
    expect(parseQuotaDump('[]')?.size).toBe(0);
  });

  it.each([[''], ['   '], ['{not json'], ['{}'], ['{"username":"hana@example.org"}'], ['"text"'], ['null'], ['12'], ['[{"username":'], ['doveadm(hana@example.org): Error: quota is not enabled']])(
    'refuses %j as a whole',
    (text) => {
      expect(parseQuotaDump(text)).toBeNull();
    },
  );

  it('converts KiB to MB with one decimal', () => {
    expect(kibToMb(0)).toBe(0);
    expect(kibToMb(51)).toBe(0);
    expect(kibToMb(52)).toBe(0.1);
    expect(kibToMb(1024)).toBe(1);
    expect(kibToMb(1536)).toBe(1.5);
    expect(kibToMb(1587)).toBe(1.5);
    expect(kibToMb(1588)).toBe(1.6);
    expect(kibToMb(10 * 1024 * 1024)).toBe(10240);
  });
});

describe('usage service', () => {
  let dir: string;
  let file: string;

  const service = (recheckSeconds = 0): UsageService =>
    new UsageService(
      loadConfig({
        REXO_HOSTNAME: 'mail.example.org',
        DATABASE_URL: 'postgresql://u:p@localhost:5432/rexo',
        REDIS_URL: 'redis://localhost:6379',
        REXO_SECRET_KEY: 'ab'.repeat(32),
        REXO_QUEUE_AGENT_TOKEN: 'queue-token',
        REXO_USAGE_FILE: file,
        REXO_USAGE_RECHECK_SECONDS: String(recheckSeconds),
      }),
    );

  /** Replaces the file the way Dovecot's side does: write beside it, then rename over it. */
  const publish = async (content: string, ageMinutes = 0): Promise<void> => {
    const tmp = `${file}.tmp`;
    await writeFile(tmp, content);
    if (ageMinutes) {
      const when = new Date(Date.now() - ageMinutes * 60 * 1000);
      await utimes(tmp, when, when);
    }
    await rename(tmp, file);
  };
  const dump = (entries: Record<string, number>): string =>
    JSON.stringify(Object.entries(entries).flatMap(([user, kib]) => [row(user, 'STORAGE', String(kib)), row(user, 'MESSAGE', '12')]));

  beforeAll(async () => {
    setLogSilent(true);
    dir = await mkdtemp(path.join(tmpdir(), 'rexo-usage-unit-'));
    file = path.join(dir, 'usage.json');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await rm(file, { recursive: true, force: true });
  });

  it('reports unknown when the file is missing', async () => {
    const usage = service();
    const snapshot = await usage.snapshot();
    expect(snapshot).toMatchObject({ usable: false, updatedAt: null });
    expect(usage.usedMb(snapshot, 'hana@example.org')).toBeNull();
    expect(usage.totalMb(snapshot, ['hana@example.org'])).toBeNull();
  });

  it('reads a good file and reports per-mailbox and total usage', async () => {
    await publish(dump({ 'hana@example.org': 1536, 'omar@example.org': 512 }));
    const usage = service();
    const snapshot = await usage.snapshot();
    expect(snapshot.usable).toBe(true);
    expect(Date.now() - (snapshot.updatedAt?.getTime() ?? 0)).toBeLessThan(5000);
    expect(usage.usedMb(snapshot, 'hana@example.org')).toBe(1.5);
    expect(usage.usedMb(snapshot, 'omar@example.org')).toBe(0.5);
    // Not in the file: unknown, not zero.
    expect(usage.usedMb(snapshot, 'new@example.org')).toBeNull();
    // Totals add the exact figures first and round once.
    expect(usage.totalMb(snapshot, ['hana@example.org', 'omar@example.org', 'new@example.org'])).toBe(2);
    expect(usage.totalMb(snapshot, [])).toBe(0);
  });

  it('notices when the file is replaced', async () => {
    const usage = service();
    await publish(dump({ 'hana@example.org': 1024 }));
    expect(usage.usedMb(await usage.snapshot(), 'hana@example.org')).toBe(1);
    // Same length, replaced at once: only the new file identity gives it away.
    await publish(dump({ 'hana@example.org': 2048 }));
    expect(usage.usedMb(await usage.snapshot(), 'hana@example.org')).toBe(2);
    await rm(file);
    expect((await usage.snapshot()).usable).toBe(false);
    await publish(dump({ 'hana@example.org': 3072 }));
    expect(usage.usedMb(await usage.snapshot(), 'hana@example.org')).toBe(3);
  });

  it('does not look at the disk more often than the recheck interval', async () => {
    const usage = service(3600);
    await publish(dump({ 'hana@example.org': 1024 }));
    expect(usage.usedMb(await usage.snapshot(), 'hana@example.org')).toBe(1);
    await publish(dump({ 'hana@example.org': 9216 }));
    expect(usage.usedMb(await usage.snapshot(), 'hana@example.org')).toBe(1);
  });

  it('answers many simultaneous requests from one read', async () => {
    await publish(dump({ 'hana@example.org': 1024 }));
    const usage = service();
    const snapshots = await Promise.all(Array.from({ length: 50 }, () => usage.snapshot()));
    expect(new Set(snapshots.map((s) => usage.usedMb(s, 'hana@example.org')))).toEqual(new Set([1]));
  });

  it('reports unknown, with the file’s age, once the figures are older than 30 minutes', async () => {
    await publish(dump({ 'hana@example.org': 1024 }), 29);
    const usage = service();
    expect((await usage.snapshot()).usable).toBe(true);

    await publish(dump({ 'hana@example.org': 1024 }), 31);
    const stale = await usage.snapshot();
    expect(stale.usable).toBe(false);
    expect(usage.usedMb(stale, 'hana@example.org')).toBeNull();
    expect(usage.totalMb(stale, ['hana@example.org'])).toBeNull();
    const age = Date.now() - (stale.updatedAt?.getTime() ?? 0);
    expect(age).toBeGreaterThan(USAGE_MAX_AGE_MS);
    expect(age).toBeLessThan(USAGE_MAX_AGE_MS + 2 * 60 * 1000);
  });

  it('goes stale by itself when Dovecot stops writing, without the file changing', async () => {
    await publish(dump({ 'hana@example.org': 1024 }));
    const usage = service();
    expect((await usage.snapshot()).usable).toBe(true);
    const later = await usage.snapshot(Date.now() + USAGE_MAX_AGE_MS + 60000);
    expect(later.usable).toBe(false);
    expect(later.updatedAt).not.toBeNull();
  });

  it.each([['empty', ''], ['cut short', '[{"username":"hana@example.org","type":"STORAGE","va'], ['an object', '{"hana@example.org":1024}'], ['an error message', 'doveadm: Error: connect() failed']])(
    'reports unknown, with no time, when the file is %s',
    async (_name, content) => {
      await publish(content);
      const usage = service();
      const snapshot = await usage.snapshot();
      expect(snapshot).toMatchObject({ usable: false, updatedAt: null });
      expect(usage.usedMb(snapshot, 'hana@example.org')).toBeNull();
    },
  );

  it('reports unknown when the path is a directory', async () => {
    await mkdir(file);
    expect(await service().snapshot()).toMatchObject({ usable: false, updatedAt: null });
  });

  it('recovers after a broken file is replaced by a good one', async () => {
    const usage = service();
    await publish('{broken');
    expect((await usage.snapshot()).usable).toBe(false);
    await publish(dump({ 'hana@example.org': 1024 }));
    expect(usage.usedMb(await usage.snapshot(), 'hana@example.org')).toBe(1);
  });
});

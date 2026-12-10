import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/config';

const valid = {
  REXO_HOSTNAME: 'mail.example.org',
  REXO_VERSION: 'v1.0.0',
  DATABASE_URL: 'postgresql://rexo_app:secret@postgres:5432/rexo',
  REDIS_URL: 'redis://:secret@redis:6379',
  REXO_SECRET_KEY: '0123456789abcdef'.repeat(4),
  REXO_BOOTSTRAP_TOKEN: 'a-long-bootstrap-token-value',
  REXO_QUEUE_AGENT_TOKEN: 'queue-token',
  RSPAMD_CONTROLLER_PASSWORD: 'rspamd',
  REXO_ANTIVIRUS: '1',
};

function problems(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  return [];
}

describe('configuration', () => {
  it('reads the contract variables and fills in the documented defaults', () => {
    const config = loadConfig(valid);
    expect(config).toMatchObject({
      hostname: 'mail.example.org',
      version: 'v1.0.0',
      port: 4000,
      antivirus: true,
      queueAgentUrl: 'http://postfix:8025',
      rspamdUrl: 'http://rspamd:11334',
      dkimDir: '/var/lib/rexo/dkim',
      dkimMapDir: '/var/lib/rexo/dkim',
      postfixAddr: 'postfix:25',
      dovecotAddr: 'dovecot:143',
      clamavAddr: 'clamav:3310',
      cookieSecure: true,
      usageFile: '/var/lib/rexo/usage/usage.json',
      usageRecheckSeconds: 5,
    });
    expect(config.secretKey).toHaveLength(32);
  });

  it('names every missing variable at once', () => {
    const found = problems({});
    for (const name of ['REXO_HOSTNAME', 'DATABASE_URL', 'REDIS_URL', 'REXO_SECRET_KEY', 'REXO_QUEUE_AGENT_TOKEN']) {
      expect(found).toContain(`${name} is missing.`);
    }
  });

  it('explains what to do in the message', () => {
    expect(() => loadConfig({})).toThrow(/cannot start because its configuration is not valid/);
    expect(() => loadConfig({})).toThrow(/\.env/);
  });

  it.each([
    [{ REXO_SECRET_KEY: 'too-short' }, /REXO_SECRET_KEY must be exactly 64 hexadecimal/],
    [{ REXO_SECRET_KEY: 'z'.repeat(64) }, /REXO_SECRET_KEY/],
    [{ REXO_HOSTNAME: 'localhost' }, /REXO_HOSTNAME must be a fully qualified hostname/],
    [{ REXO_HOSTNAME: 'mail example.org' }, /REXO_HOSTNAME/],
    [{ DATABASE_URL: 'mysql://x/y' }, /DATABASE_URL must start with/],
    [{ DATABASE_URL: 'not a url' }, /DATABASE_URL is not a valid URL/],
    [{ REDIS_URL: 'http://redis' }, /REDIS_URL must start with/],
    [{ REXO_BOOTSTRAP_TOKEN: 'short' }, /REXO_BOOTSTRAP_TOKEN must be at least 16/],
    [{ REXO_ANTIVIRUS: 'yes' }, /REXO_ANTIVIRUS must be 0 or 1/],
    [{ PORT: '70000' }, /PORT must be a whole number/],
    [{ PORT: 'abc' }, /PORT must be a whole number/],
    [{ REXO_DKIM_DIR: 'relative/path' }, /REXO_DKIM_DIR must be an absolute path/],
    [{ REXO_USAGE_FILE: 'usage.json' }, /REXO_USAGE_FILE must be an absolute path/],
    [{ REXO_POSTFIX_ADDR: 'postfix' }, /REXO_POSTFIX_ADDR must look like host:port/],
    [{ REXO_QUEUE_AGENT_URL: 'ftp://postfix' }, /REXO_QUEUE_AGENT_URL must start with/],
  ])('rejects %j', (override, message) => {
    expect(problems({ ...valid, ...override }).join('\n')).toMatch(message);
  });

  it('never puts a secret value in the error', () => {
    const secret = 'super-secret-database-password';
    try {
      loadConfig({ ...valid, DATABASE_URL: `mysql://user:${secret}@db/x`, REXO_SECRET_KEY: 'bad' });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain(secret);
    }
  });

  it('derives the database and Redis URLs from the passwords, as the contract describes', () => {
    const { DATABASE_URL: _db, REDIS_URL: _redis, ...rest } = valid;
    const config = loadConfig({ ...rest, REXO_DB_APP_PASSWORD: 'p@ss/word', REDIS_PASSWORD: 'r:ed is' });
    expect(config.databaseUrl).toBe('postgresql://rexo_app:p%40ss%2Fword@postgres:5432/rexo');
    expect(config.redisUrl).toBe('redis://:r%3Aed%20is@redis:6379');
    // An explicit URL wins.
    expect(loadConfig({ ...valid, REXO_DB_APP_PASSWORD: 'other' }).databaseUrl).toBe(valid.DATABASE_URL);
  });

  it('starts without a setup token, which the compose file passes as empty', () => {
    expect(loadConfig({ ...valid, REXO_BOOTSTRAP_TOKEN: '' }).bootstrapToken).toBe('');
    const { REXO_BOOTSTRAP_TOKEN: _token, ...rest } = valid;
    expect(loadConfig(rest).bootstrapToken).toBe('');
  });

  it('reads the internal API token, starts without one, and refuses a short one', () => {
    expect(loadConfig({ ...valid, REXO_INTERNAL_TOKEN: 'f'.repeat(64) }).internalToken).toBe('f'.repeat(64));
    expect(loadConfig(valid).internalToken).toBe('');
    expect(problems({ ...valid, REXO_INTERNAL_TOKEN: 'short' })).toEqual(['REXO_INTERNAL_TOKEN must be at least 32 characters.']);
  });

  it('treats blank optional values as not set', () => {
    const config = loadConfig({ ...valid, REXO_ANTIVIRUS: '', REXO_VERSION: '  ', ACME_EMAIL: '' });
    expect(config.antivirus).toBe(false);
    expect(config.version).toBe('dev');
  });
});

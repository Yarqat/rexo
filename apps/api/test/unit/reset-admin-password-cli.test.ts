import { describe, expect, it } from 'vitest';
import { CliError, databaseUrl, EXIT, formatListing, parseArgs, parseInput, runCli } from '../../src/cli/reset-admin-password';

describe('reset-admin-password arguments', () => {
  it('accepts only --list and --remove-second-factor', () => {
    expect(parseArgs([])).toEqual({ list: false, removeSecondFactor: false });
    expect(parseArgs(['--list'])).toEqual({ list: true, removeSecondFactor: false });
    expect(parseArgs(['--remove-second-factor'])).toEqual({ list: false, removeSecondFactor: true });
    expect(() => parseArgs(['--list', '--remove-second-factor'])).toThrow(CliError);
  });

  it('refuses anything that could carry a password or an address', () => {
    for (const argv of [['secret-password-1'], ['--password', 'x'], ['--password=x'], ['owner@example.org'], ['-p']]) {
      let caught: unknown;
      try {
        parseArgs(argv);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(CliError);
      expect((caught as CliError).exitCode).toBe(EXIT.usage);
      expect((caught as CliError).message).toContain('never from the command line');
      expect((caught as CliError).message).not.toContain('secret-password-1');
    }
  });

  it('never reads standard input or the database when the arguments are wrong', async () => {
    let asked = false;
    const errors: string[] = [];
    const code = await runCli(['hunter2-hunter2'], { DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none' }, {
      readInput: async () => {
        asked = true;
        return '';
      },
      out: () => undefined,
      err: (text) => errors.push(text),
    });
    expect(code).toBe(EXIT.usage);
    expect(asked).toBe(false);
    expect(errors.join('')).not.toContain('hunter2');
  });
});

describe('reset-admin-password input', () => {
  it('reads email, password and confirmation, one per line', () => {
    expect(parseInput(' Owner@Example.org \ncorrect horse battery\ncorrect horse battery\n')).toEqual({
      email: 'owner@example.org',
      password: 'correct horse battery',
      confirmation: 'correct horse battery',
    });
  });

  it('keeps spaces in passwords and drops a Windows line end', () => {
    expect(parseInput('a@b.c\r\n  spaced pass  \r\n  spaced pass  \r\n')).toMatchObject({ password: '  spaced pass  ', confirmation: '  spaced pass  ' });
  });

  it('refuses empty or oversized input', () => {
    expect(() => parseInput('')).toThrow('No email address');
    expect(() => parseInput('a@b.c\n')).toThrow('No new password');
    expect(() => parseInput(`a@b.c\n${'x'.repeat(9000)}\n`)).toThrow('too long');
  });
});

describe('reset-admin-password helpers', () => {
  it('prints one tab-separated line per administrator', () => {
    expect(
      formatListing([
        { email: 'owner@example.org', roles: 'server owner', status: '' },
        { email: 'x@example.org', roles: 'organisation admin (Tab\tOrg)', status: 'turned off' },
      ]),
    ).toBe('owner@example.org\tserver owner\t\nx@example.org\torganisation admin (Tab Org)\tturned off\n');
  });

  it('finds the database the way the container does', () => {
    expect(databaseUrl({ DATABASE_URL: 'postgresql://a@b/c' })).toBe('postgresql://a@b/c');
    expect(databaseUrl({ REXO_DB_APP_PASSWORD: 'p@ss/word' })).toBe('postgresql://rexo_app:p%40ss%2Fword@postgres:5432/rexo');
    expect(() => databaseUrl({})).toThrow('DATABASE_URL is not set');
  });
});

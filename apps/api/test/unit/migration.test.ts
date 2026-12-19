import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/config';
import { parseCsv } from '../../src/migration/csv';
import { PROVIDER_PRESETS, presetFor } from '../../src/migration/presets';
import { folderRuleProblems, sourceProblems } from '../../src/migration/rules';

describe('CSV for bulk migrations', () => {
  it('reads plain, quoted and multi-line fields with their line numbers', () => {
    const rows = parseCsv('﻿mailbox,user,password\r\nhana@example.org, hana , "pa,ss ""1"""\n\nomar@example.com,omar,"two\nlines"\n');
    expect(rows).toEqual([
      { line: 1, cells: ['mailbox', 'user', 'password'] },
      { line: 2, cells: ['hana@example.org', 'hana', 'pa,ss "1"'] },
      { line: 4, cells: ['omar@example.com', 'omar', 'two\nlines'] },
    ]);
  });

  it('refuses a quote that is never closed', () => {
    expect(() => parseCsv('a,"b\n')).toThrow(/never closed/);
  });
});

describe('migration rules', () => {
  const ok = { host: 'imap.gmail.com', port: 993, tls: 'imaps', username: 'hana@gmail.com', password: 'secret' };

  it('accepts a normal source and refuses what the agent would refuse', () => {
    expect(sourceProblems(ok)).toEqual({});
    expect(Object.keys(sourceProblems({ ...ok, host: '203.0.113.25' }))).toEqual(['source.host']);
    expect(Object.keys(sourceProblems({ ...ok, host: 'localhost' }))).toEqual(['source.host']);
    expect(Object.keys(sourceProblems({ ...ok, port: 25 }))).toEqual(['source.port']);
    expect(Object.keys(sourceProblems({ ...ok, password: 'a\nb' }))).toEqual(['source.password']);
    expect(Object.keys(sourceProblems({ ...ok, listPrefix: 'IN*' }))).toEqual(['source.listPrefix']);
    expect(sourceProblems({ ...ok, port: 1143 })).toEqual({});
  });

  it('checks folder rules', () => {
    expect(folderRuleProblems(['\\All', '[Gmail]/All Mail', 'Spam*'], [{ from: '[Gmail]/Sent Mail', to: 'Sent' }])).toEqual({});
    expect(Object.keys(folderRuleProblems(['-x', ' a'], [{ from: 'Sent', to: 'Sent' }, { from: 'A', to: 'B*' }]))).toEqual([
      'exclude.0',
      'exclude.1',
      'folderMap.0.to',
      'folderMap.1.to',
    ]);
  });

  it('has presets whose own rules pass those checks', () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(folderRuleProblems(preset.exclude, preset.folderMap), preset.id).toEqual({});
      if (preset.host) expect(sourceProblems({ host: preset.host, port: preset.port, tls: preset.tls, username: 'x' }), preset.id).toEqual({});
      expect(preset.notes.length).toBeGreaterThan(0);
    }
    expect(presetFor('unknown').id).toBe('other');
  });
});

describe('agent configuration', () => {
  const base = {
    REXO_HOSTNAME: 'mail.example.org',
    DATABASE_URL: 'postgresql://rexo_app:secret@postgres:5432/rexo',
    REDIS_URL: 'redis://:secret@redis:6379',
    REXO_SECRET_KEY: '0123456789abcdef'.repeat(4),
    REXO_QUEUE_AGENT_TOKEN: 'queue-token',
  };

  it('defaults to the agents on their private networks, off without tokens', () => {
    const config = loadConfig(base);
    expect(config).toMatchObject({
      migrationAgentUrl: 'http://dovecot-migrate:8028',
      migrationAgentToken: '',
      backupAgentUrl: 'http://backup-agent:8027',
      backupAgentToken: '',
    });
  });

  it('refuses short tokens and bad addresses', () => {
    expect(() => loadConfig({ ...base, REXO_MIGRATION_AGENT_TOKEN: 'short' })).toThrow(/REXO_MIGRATION_AGENT_TOKEN must be at least 16/);
    expect(() => loadConfig({ ...base, REXO_BACKUP_AGENT_URL: 'ftp://x' })).toThrow(/REXO_BACKUP_AGENT_URL/);
  });
});

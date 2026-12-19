import { describe, expect, it } from 'vitest';
import { installedFrom } from '../../src/system/host-update.service';
import {
  type CheckCache,
  commitIds,
  compareReleaseTags,
  compareVersions,
  EMPTY_CACHE,
  type Installed,
  installedChannel,
  installedLabel,
  normalizeInstalled,
  parseCache,
  parseStatusFile,
  parseVersionFile,
  tailLines,
  updateView,
} from '../../src/system/versions';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

/** A signed release install, as this installer records it: the version without "v". */
const release = (tag: string): Installed => ({ version: tag.replace(/^v/, ''), commit: null, ref: tag, source: 'release', signed: true });
/** A branch install: the VERSION file's value and the commit. */
const branch = (commit: string, version: string | null = '1.0.0'): Installed => ({ version, commit, ref: 'main', source: 'remote', signed: false });
/** A branch install from before the VERSION file: only the commit, which was kept in REXO_VERSION. */
const legacyBranch = (value: string): Installed => ({ ...normalizeInstalled(value, null), ref: 'main', source: 'remote', signed: false });

describe('release tags', () => {
  it('compare by number, with a pre-release before its release', () => {
    expect(compareReleaseTags('v1.2.0', 'v1.10.0')).toBe(-1);
    expect(compareReleaseTags('v2.0.0', 'v1.99.99')).toBe(1);
    expect(compareReleaseTags('v1.2.3', 'v1.2.3')).toBe(0);
    expect(compareReleaseTags('v1.2.0-rc.1', 'v1.2.0')).toBe(-1);
    expect(compareReleaseTags('v1.2.0-rc.2', 'v1.2.0-rc.10')).toBe(-1);
    expect(compareReleaseTags('v1.2.0-alpha', 'v1.2.0-beta')).toBe(-1);
    expect(compareReleaseTags('main', 'v1.0.0')).toBeNull();
  });

  it('compare product versions with or without the "v"', () => {
    expect(compareVersions('1.0.1', '1.0.0')).toBe(1);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-rc.1', 'v1.0.0')).toBe(-1);
    expect(compareVersions(SHA_A, '1.0.0')).toBeNull();
  });
});

describe('the installed version and commit', () => {
  it('reads today’s two values as they are', () => {
    expect(normalizeInstalled('1.0.0', SHA_A)).toEqual({ version: '1.0.0', commit: SHA_A });
    expect(normalizeInstalled('1.0.0', '')).toEqual({ version: '1.0.0', commit: null });
  });

  it('reads the older single value: a commit is the commit with the version unknown, a tag is the version', () => {
    expect(normalizeInstalled(SHA_A, '')).toEqual({ version: null, commit: SHA_A });
    expect(normalizeInstalled(SHA_A, undefined)).toEqual({ version: null, commit: SHA_A });
    expect(normalizeInstalled('v1.2.0', null)).toEqual({ version: '1.2.0', commit: null });
    expect(normalizeInstalled('unknown', '')).toEqual({ version: null, commit: null });
    expect(normalizeInstalled('local-20261219', 'not-a-commit')).toEqual({ version: 'local-20261219', commit: null });
  });

  it('names the commit whole and short, and the channel', () => {
    expect(commitIds(SHA_A)).toEqual({ full: SHA_A, short: 'aaaaaaa' });
    expect(commitIds(null)).toBeNull();
    expect(installedChannel(release('v1.2.0'))).toBe('release');
    expect(installedChannel(branch(SHA_A))).toBe('branch');
    expect(installedChannel(legacyBranch(SHA_A))).toBe('branch');
    // Without version.json: a version alone reads as a release, a commit as a branch.
    expect(installedChannel({ version: '1.0.0', commit: null, source: null, signed: false })).toBe('release');
    expect(installedChannel({ version: '1.0.0', commit: SHA_A, source: null, signed: false })).toBe('branch');
  });

  it('gives a short label for logs and the update status', () => {
    expect(installedLabel(release('v1.2.0'))).toBe('1.2.0');
    expect(installedLabel(branch(SHA_A))).toBe('1.0.0+aaaaaaa');
    expect(installedLabel(legacyBranch(SHA_A))).toBe('aaaaaaa');
    expect(installedLabel({ version: null, commit: null, source: null, signed: false })).toBe('unknown');
  });

  it('prefers version.json and falls back to what the container was started with', () => {
    const file = parseVersionFile(JSON.stringify({ version: SHA_A, ref: 'main', source: 'remote', updater: 'systemd' }));
    expect(installedFrom(file, { version: '9.9.9', commit: '' })).toMatchObject({ version: null, commit: SHA_A, source: 'remote' });
    expect(installedFrom(null, { version: '1.0.0', commit: SHA_B })).toEqual({ version: '1.0.0', commit: SHA_B, ref: null, source: null, signed: false });
    expect(installedFrom(null, { version: SHA_B, commit: '' })).toMatchObject({ version: null, commit: SHA_B });
  });
});

describe('version.json', () => {
  it('reads what the installer writes', () => {
    const file = parseVersionFile(
      JSON.stringify({ version: '1.2.0', commit: SHA_A, ref: 'v1.2.0', source: 'release', signed: true, branch: 'main', repository: 'Yarqat/rexo', updater: 'systemd' }),
    );
    expect(file).toEqual({ version: '1.2.0', commit: SHA_A, ref: 'v1.2.0', source: 'release', signed: true, branch: 'main', repository: 'Yarqat/rexo', updater: 'systemd' });
  });

  it('reads an older installer’s file, which has no commit', () => {
    const file = parseVersionFile(JSON.stringify({ version: SHA_A, ref: 'main', source: 'remote', signed: false, branch: 'main', repository: 'Yarqat/rexo', updater: 'systemd' }));
    expect(file).toMatchObject({ version: SHA_A, commit: null });
  });

  it('leaves out anything odd instead of trusting it', () => {
    const file = parseVersionFile(
      JSON.stringify({ version: 'v1 ; rm -rf /', commit: 'abc', ref: 'feat/"x"', source: 'ftp', signed: 'yes', branch: '../../orgs', repository: '../..', updater: 'cron' }),
    );
    expect(file).toEqual({ version: null, commit: null, ref: null, source: null, signed: false, branch: 'main', repository: 'Yarqat/rexo', updater: 'none' });
    expect(parseVersionFile('not json')).toBeNull();
    expect(parseVersionFile('[1]')).toBeNull();
  });
});

describe('whether an update is available', () => {
  const releaseCache = (tag: string): CheckCache => ({
    ...EMPTY_CACHE,
    checkedAt: '2026-12-19T10:00:00.000Z',
    release: { tag, name: `Rexo ${tag}`, url: `https://github.com/Yarqat/rexo/releases/tag/${tag}`, publishedAt: '2026-12-18T09:00:00Z' },
  });

  it('compares a release install with the newest release by version', () => {
    expect(updateView(release('v1.2.0'), releaseCache('v1.3.0'))).toMatchObject({
      channel: 'release',
      latest: 'v1.3.0',
      latestVersion: '1.3.0',
      latestCommit: null,
      updateAvailable: true,
      releaseName: 'Rexo v1.3.0',
    });
    // The release installed is the latest: nothing newer.
    expect(updateView(release('v1.3.0'), releaseCache('v1.3.0')).updateAvailable).toBe(false);
    expect(updateView(release('v1.4.0'), releaseCache('v1.3.0')).updateAvailable).toBe(false);
    expect(updateView(release('v1.3.0'), releaseCache('v1.3.1-rc.1')).updateAvailable).toBe(true);
    // A release installed by an older installer, recorded as its tag.
    expect(updateView({ ...normalizeInstalled('v1.3.0', null), ref: 'v1.3.0', source: 'release', signed: true }, releaseCache('v1.3.0')).updateAvailable).toBe(false);
  });

  it('offers a signed release to a branch install only when it is a higher version, as rexo update would install it', () => {
    expect(updateView(branch(SHA_A, '1.0.0'), releaseCache('v1.1.0'))).toMatchObject({ channel: 'release', updateAvailable: true });
    expect(updateView(branch(SHA_A, '1.0.0'), releaseCache('v1.0.0')).updateAvailable).toBe(false);
    // A branch install from before the VERSION file cannot be compared by version; the release is the way onward.
    expect(updateView(legacyBranch(SHA_A), releaseCache('v1.0.0'))).toMatchObject({ channel: 'release', updateAvailable: true });
    // A local copy cannot be compared: nothing is claimed.
    expect(updateView({ version: 'local-20261219', commit: null, ref: 'local', source: 'local', signed: false }, releaseCache('v1.0.0')).updateAvailable).toBe(false);
  });

  describe('on a branch, while no release exists', () => {
    const cache: CheckCache = {
      ...EMPTY_CACHE,
      checkedAt: '2026-12-19T10:00:00.000Z',
      branch: { name: 'main', sha: SHA_B, url: 'https://github.com/Yarqat/rexo/compare/x...y', date: null, aheadBy: 3, base: SHA_A, version: '1.0.0' },
    };

    it('compares commits and counts the new ones', () => {
      expect(updateView(branch(SHA_A), cache)).toMatchObject({ channel: 'branch', latest: SHA_B, latestCommit: SHA_B, updateAvailable: true, newChanges: 3 });
      // Updated since the count was made: the old count is not shown.
      expect(updateView(branch('c'.repeat(40)), cache)).toMatchObject({ updateAvailable: true, newChanges: null });
      // Ahead of the branch (GitHub counts 0 new): nothing to install.
      expect(updateView(branch(SHA_A), { ...cache, branch: { ...cache.branch!, aheadBy: 0 } }).updateAvailable).toBe(false);
    });

    it('is up to date when the installed commit is the head, whatever the version says', () => {
      expect(updateView(branch(SHA_B), cache)).toMatchObject({ updateAvailable: false, newChanges: 0, latestVersion: null });
      expect(updateView(branch(SHA_B, '0.9.0'), cache)).toMatchObject({ updateAvailable: false, newChanges: 0 });
    });

    it('works for a server that knows only its commit, from the older single value', () => {
      expect(updateView(legacyBranch(SHA_A), cache)).toMatchObject({ updateAvailable: true, newChanges: 3 });
      expect(updateView(legacyBranch(SHA_B), cache)).toMatchObject({ updateAvailable: false, newChanges: 0 });
    });

    it('names the branch’s version only when it is higher than the installed one', () => {
      expect(updateView(branch(SHA_A, '1.0.0'), cache).latestVersion).toBeNull();
      const bumped: CheckCache = { ...cache, branch: { ...cache.branch!, version: '1.1.0' } };
      expect(updateView(branch(SHA_A, '1.0.0'), bumped).latestVersion).toBe('1.1.0');
      // The installed version is not known: the branch's is worth showing.
      expect(updateView(legacyBranch(SHA_A), cache).latestVersion).toBe('1.0.0');
      expect(updateView(branch(SHA_A, '1.0.0'), { ...cache, branch: { ...cache.branch!, version: null } }).latestVersion).toBeNull();
    });

    it('claims nothing when the installed commit is not known', () => {
      expect(updateView({ version: 'local-20261219', commit: null, ref: 'local', source: 'local', signed: false }, cache)).toMatchObject({
        updateAvailable: false,
        newChanges: null,
      });
    });
  });

  it('never moves a signed install to the branch', () => {
    const cache: CheckCache = { ...EMPTY_CACHE, branch: { name: 'main', sha: SHA_B, url: 'https://github.com/x', date: null, aheadBy: 3, base: null, version: '9.0.0' } };
    expect(updateView(release('v1.0.0'), cache)).toMatchObject({ channel: 'release', latest: null, latestVersion: null, updateAvailable: false });
  });

  it('says nothing before the first answer', () => {
    expect(updateView(release('v1.0.0'), EMPTY_CACHE)).toMatchObject({ latest: null, updateAvailable: false });
  });

  it('reads back a stored cache, dropping what does not fit', () => {
    expect(parseCache(null)).toEqual(EMPTY_CACHE);
    expect(parseCache({ checkedAt: 'x', release: { tag: 1 }, branch: { name: 'main', sha: SHA_A, url: 'u', aheadBy: -2, version: '1.0; rm' } })).toEqual({
      checkedAt: 'x',
      attemptedAt: null,
      error: null,
      release: null,
      branch: { name: 'main', sha: SHA_A, url: 'u', date: null, aheadBy: null, base: null, version: null },
    });
    expect(parseCache({ branch: { name: 'main', sha: SHA_A, url: 'u', version: '1.2.0' } }).branch?.version).toBe('1.2.0');
  });
});

describe('update-status.json', () => {
  it('reads the states the host writes and refuses anything else', () => {
    expect(
      parseStatusFile(JSON.stringify({ state: 'rolled-back', from: 'v1.0.0', to: 'v1.1.0', startedAt: '2026-12-19T10:00:00Z', finishedAt: '2026-12-19T10:04:00Z', message: 'Went back.' })),
    ).toEqual({ state: 'rolled-back', from: 'v1.0.0', to: 'v1.1.0', startedAt: '2026-12-19T10:00:00Z', finishedAt: '2026-12-19T10:04:00Z', message: 'Went back.' });
    expect(parseStatusFile(JSON.stringify({ state: 'exploded' }))).toBeNull();
    expect(parseStatusFile('{')).toBeNull();
    expect(parseStatusFile(JSON.stringify({ state: 'running', startedAt: 'yesterday' }))).toMatchObject({ state: 'running', startedAt: null });
  });

  it('keeps the last lines of the log without colour codes', () => {
    const log = Array.from({ length: 250 }, (_, i) => `\u001b[32mline ${i}\u001b[0m`).join('\n') + '\n';
    const lines = tailLines(log, 200);
    expect(lines).toHaveLength(200);
    expect(lines[0]).toBe('line 50');
    expect(lines[199]).toBe('line 249');
    expect(tailLines('a\r\nb\u0007c\n', 10)).toEqual(['a', 'bc']);
  });
});

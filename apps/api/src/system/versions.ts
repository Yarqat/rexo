/**
 * Version facts and comparisons for update checks, kept free of I/O so they
 * can be tested on their own. What is installed comes from version.json,
 * written by the installer into its run folder (installer/install.sh,
 * write_version_file); what is newest comes from GitHub (UpdateCheckService).
 */

export const DEFAULT_REPOSITORY = 'Yarqat/rexo';
export const DEFAULT_BRANCH = 'main';

/** Release tags look like v1.2.3 or v1.2.3-rc.1 (the installer's REXO_RELEASE_TAG_RE). */
export const RELEASE_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.]+))?$/;
/** The product version, as the VERSION file at the top of the repository holds it: 1.2.3 or 1.2.3-rc.1. */
export const PRODUCT_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.]+))?$/;
/** A full git commit id, as the installer records for a branch install. */
export const COMMIT_RE = /^[0-9a-f]{40}$/;
/** Values that mean "not known" rather than naming a version. */
const UNKNOWN_VALUES = new Set(['', 'unknown']);
const REPOSITORY_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,100}$/;
const VALUE_RE = /^[A-Za-z0-9._+/-]{1,100}$/;

export type InstallSource = 'release' | 'remote' | 'local';
export type UpdaterKind = 'systemd' | 'periodic' | 'none';

/** What the installer wrote to version.json. */
export interface HostVersionFile {
  /** The product version (1.2.3). Older installers wrote the commit id or the release tag here. */
  version: string | null;
  /** The full commit id of the installed source, when known. Missing from older installers' files. */
  commit: string | null;
  ref: string | null;
  source: InstallSource | null;
  signed: boolean;
  branch: string;
  repository: string;
  updater: UpdaterKind;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanValue(value: unknown, re: RegExp): string | null {
  return typeof value === 'string' && re.test(value) ? value : null;
}

/** For values that go into a GitHub URL: no "." or ".." parts that could walk out of the path. */
function cleanPath(value: unknown, re: RegExp): string | null {
  const s = cleanValue(value, re);
  return s && !s.split('/').some((part) => part === '' || /^\.+$/.test(part)) ? s : null;
}

/** Reads version.json. Anything malformed is left out rather than trusted; null when it is not JSON at all. */
export function parseVersionFile(text: string): HostVersionFile | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const source = raw.source === 'release' || raw.source === 'remote' || raw.source === 'local' ? raw.source : null;
  const updater = raw.updater === 'systemd' || raw.updater === 'periodic' ? raw.updater : 'none';
  return {
    version: cleanValue(raw.version, VALUE_RE),
    commit: cleanValue(raw.commit, COMMIT_RE),
    ref: cleanValue(raw.ref, VALUE_RE),
    source,
    signed: raw.signed === true,
    branch: cleanPath(raw.branch, BRANCH_RE) ?? DEFAULT_BRANCH,
    repository: cleanPath(raw.repository, REPOSITORY_RE) ?? DEFAULT_REPOSITORY,
    updater,
  };
}

/** -1, 0 or 1. A pre-release sorts before its release (v1.2.0-rc.1 < v1.2.0). Null when either is not a release tag. */
export function compareReleaseTags(a: string, b: string): number | null {
  const x = RELEASE_TAG_RE.exec(a);
  const y = RELEASE_TAG_RE.exec(b);
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i += 1) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  const pa = x[4];
  const pb = y[4];
  if (pa === pb) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  // Dot-separated identifiers: numbers compare as numbers and sort before words.
  const ia = pa.split('.');
  const ib = pb.split('.');
  for (let i = 0; i < Math.max(ia.length, ib.length); i += 1) {
    const s = ia[i];
    const t = ib[i];
    if (s === undefined) return -1;
    if (t === undefined) return 1;
    const ns = /^\d+$/.test(s);
    const nt = /^\d+$/.test(t);
    if (ns && nt) {
      const d = Number(s) - Number(t);
      if (d !== 0) return d < 0 ? -1 : 1;
    } else if (ns !== nt) {
      return ns ? -1 : 1;
    } else if (s !== t) {
      return s < t ? -1 : 1;
    }
  }
  return 0;
}

/** -1, 0 or 1 for two product versions, with or without a leading "v". Null when either is not one. */
export function compareVersions(a: string, b: string): number | null {
  const tag = (s: string) => (s.startsWith('v') ? s : `v${s}`);
  return compareReleaseTags(tag(a), tag(b));
}

/** What is running here, as the update check sees it. */
export interface Installed {
  /** The product version (1.2.3), or another name the installer recorded (local-..., dev). Null when not known. */
  version: string | null;
  /** The full commit id, when known. */
  commit: string | null;
  ref: string | null;
  source: InstallSource | null;
  signed: boolean;
}

export interface VersionPair {
  version: string | null;
  commit: string | null;
}

/**
 * The version and commit from what the installer recorded. Servers installed
 * before the VERSION file kept one value only: a commit id (branch installs),
 * which is the commit with the version not known, or a release tag, which is
 * the version without its "v". The next update writes both.
 */
export function normalizeInstalled(version: string | null | undefined, commit: string | null | undefined): VersionPair {
  let v = version?.trim() ?? '';
  let c = commit?.trim() ?? '';
  if (!c && COMMIT_RE.test(v)) {
    c = v;
    v = '';
  }
  if (RELEASE_TAG_RE.test(v)) v = v.slice(1);
  return { version: UNKNOWN_VALUES.has(v) ? null : v, commit: COMMIT_RE.test(c) ? c : null };
}

export interface CommitIds {
  full: string;
  /** The first 7 characters, as GitHub shows a commit. */
  short: string;
}

export function commitIds(commit: string | null): CommitIds | null {
  return commit && COMMIT_RE.test(commit) ? { full: commit, short: commit.slice(0, 7) } : null;
}

/** How this server was installed: from a signed release, or from a branch (or a local copy). */
export function installedChannel(installed: Pick<Installed, 'version' | 'commit' | 'source' | 'signed'>): 'release' | 'branch' {
  if (installed.signed || installed.source === 'release') return 'release';
  if (installed.source) return 'branch';
  // No version.json (a container started by hand, tests): a version without a commit reads as a release.
  return !installed.commit && installed.version !== null && PRODUCT_VERSION_RE.test(installed.version) ? 'release' : 'branch';
}

/**
 * A short name for logs, audit records and the update status: "1.2.3" for a
 * release, "1.2.3+4be21d0" for a branch install, "4be21d0" when only the
 * commit is known, as the installer writes them into update-status.json.
 */
export function installedLabel(installed: Pick<Installed, 'version' | 'commit' | 'source' | 'signed'>): string {
  const short = installed.commit?.slice(0, 7) ?? null;
  if (installed.version && (!short || installedChannel(installed) === 'release')) return installed.version;
  if (installed.version) return `${installed.version}+${short}`;
  return short ?? 'unknown';
}

/** The last answers from GitHub, kept in the settings table between checks. */
export interface CheckCache {
  /** When GitHub last answered properly. */
  checkedAt: string | null;
  /** When Rexo last asked, answered or not. Checks are at least 6 hours apart by this. */
  attemptedAt: string | null;
  /** Why the last attempt failed, or null. The answers below are then the last good ones. */
  error: string | null;
  /** The newest published release, or null when none is published. */
  release: { tag: string; name: string | null; url: string; publishedAt: string | null } | null;
  /** The head of the branch, asked only while no release is published. */
  branch: {
    name: string;
    sha: string;
    url: string;
    date: string | null;
    /** Commits on the branch that `base` does not have, when GitHub could compare them. */
    aheadBy: number | null;
    /** The installed commit the count is for. */
    base: string | null;
    /** The branch's VERSION file, when it could be read and holds a version. */
    version: string | null;
  } | null;
}

export const EMPTY_CACHE: CheckCache = { checkedAt: null, attemptedAt: null, error: null, release: null, branch: null };

export function parseCache(value: unknown): CheckCache {
  if (!isRecord(value)) return { ...EMPTY_CACHE };
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const release = isRecord(value.release) && typeof value.release.tag === 'string' && typeof value.release.url === 'string'
    ? { tag: value.release.tag, name: str(value.release.name), url: value.release.url, publishedAt: str(value.release.publishedAt) }
    : null;
  const b = value.branch;
  const branch = isRecord(b) && typeof b.name === 'string' && typeof b.sha === 'string' && typeof b.url === 'string'
    ? {
        name: b.name,
        sha: b.sha,
        url: b.url,
        date: str(b.date),
        aheadBy: typeof b.aheadBy === 'number' && Number.isInteger(b.aheadBy) && b.aheadBy >= 0 ? b.aheadBy : null,
        base: str(b.base),
        version: typeof b.version === 'string' && PRODUCT_VERSION_RE.test(b.version) ? b.version : null,
      }
    : null;
  return { checkedAt: str(value.checkedAt), attemptedAt: str(value.attemptedAt), error: str(value.error), release, branch };
}

/** What the admin panel is told about the newest version, worked out fresh from the cache and what is installed now. */
export interface UpdateView {
  /** release: compared with the newest signed release. branch: with the head of a branch, while no release exists. */
  channel: 'release' | 'branch';
  /** The newest release tag, or the commit at the head of the branch. */
  latest: string | null;
  /**
   * The newest product version: the release's tag without "v", or on a
   * branch its VERSION file when that is higher than the installed version
   * (or the installed version is not known).
   */
  latestVersion: string | null;
  /** Branch only: the commit at the head of the branch. */
  latestCommit: string | null;
  updateAvailable: boolean;
  /** Commits on the branch that this install does not have (branch only, when known). */
  newChanges: number | null;
  releaseName: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
}

/** Whether the release `tag` is newer than what is installed, as `rexo update` would see it. */
function releaseIsNewer(installed: Installed, tag: string): boolean {
  if (installed.version && PRODUCT_VERSION_RE.test(installed.version)) return (compareVersions(tag, installed.version) ?? 0) > 0;
  // A branch install from before the VERSION file (only its commit is
  // known) moves to the signed release with a plain `rexo update`. Any
  // other install whose version is not known (a local copy) cannot be
  // compared, so nothing is claimed.
  return installedChannel(installed) === 'branch' && installed.version === null && installed.commit !== null;
}

export function updateView(installed: Installed, cache: CheckCache): UpdateView {
  if (cache.release) {
    const r = cache.release;
    return {
      channel: 'release',
      latest: r.tag,
      latestVersion: RELEASE_TAG_RE.test(r.tag) ? r.tag.slice(1) : null,
      latestCommit: null,
      updateAvailable: releaseIsNewer(installed, r.tag),
      newChanges: null,
      releaseName: r.name,
      releaseUrl: r.url,
      publishedAt: r.publishedAt,
    };
  }
  if (cache.branch && !installed.signed) {
    // On a branch the commits are compared: the version in VERSION changes
    // only now and then, while every new commit is something to install.
    const b = cache.branch;
    const commit = installed.commit;
    const newChanges = commit && b.base === commit ? b.aheadBy : null;
    const differs = commit !== null && b.sha !== commit;
    const versionHigher =
      b.version !== null && (installed.version === null || !PRODUCT_VERSION_RE.test(installed.version) || (compareVersions(b.version, installed.version) ?? 0) > 0);
    return {
      channel: 'branch',
      latest: b.sha,
      latestVersion: versionHigher ? b.version : null,
      latestCommit: b.sha,
      updateAvailable: differs && (newChanges === null || newChanges > 0),
      newChanges: commit === null ? null : differs ? newChanges : 0,
      releaseName: b.name,
      releaseUrl: b.url,
      publishedAt: b.date,
    };
  }
  return {
    channel: installed.signed ? 'release' : 'branch',
    latest: null,
    latestVersion: null,
    latestCommit: null,
    updateAvailable: false,
    newChanges: null,
    releaseName: null,
    releaseUrl: null,
    publishedAt: null,
  };
}

/** The installer's update-status.json, as written by `rexo update-from-panel`. */
export type HostUpdateState = 'running' | 'succeeded' | 'failed' | 'rolled-back';

export interface HostUpdateStatus {
  state: HostUpdateState;
  from: string | null;
  to: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export function parseStatusFile(text: string): HostUpdateStatus | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const state = raw.state;
  if (state !== 'running' && state !== 'succeeded' && state !== 'failed' && state !== 'rolled-back') return null;
  const iso = (v: unknown): string | null => (typeof v === 'string' && ISO_RE.test(v) ? v : null);
  return {
    state,
    from: cleanValue(raw.from, VALUE_RE),
    to: cleanValue(raw.to, VALUE_RE),
    startedAt: iso(raw.startedAt),
    finishedAt: iso(raw.finishedAt),
    message: typeof raw.message === 'string' ? raw.message.slice(0, 400) : null,
  };
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*[A-Za-z]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** The last `count` lines of a log, without colour codes or other control characters. */
export function tailLines(text: string, count: number): string[] {
  const lines = text.replace(ANSI_RE, '').replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-count).map((line) => line.replace(CONTROL_RE, '').slice(0, 1000));
}

import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';
import { HostUpdateService } from './host-update.service';
import {
  type CheckCache,
  COMMIT_RE,
  DEFAULT_BRANCH,
  DEFAULT_REPOSITORY,
  EMPTY_CACHE,
  type HostVersionFile,
  type Installed,
  parseCache,
  PRODUCT_VERSION_RE,
} from './versions';

export const CHECK_CACHE_KEY = 'system.update_check';
export const UPDATE_SETTINGS_KEY = 'system.update_settings';
/** The only header sent besides Accept. No hostname, version or anything else about this server. */
export const USER_AGENT = 'Rexo.email update check';

class CheckFailed extends Error {}

interface GitHubAnswer {
  status: number;
  body: unknown;
  headers: Headers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 500) : null;
}

/** Only links to GitHub itself are passed on to the admin panel. */
function githubUrl(value: unknown): string | null {
  const s = str(value);
  return s && s.startsWith('https://github.com/') ? s : null;
}

/**
 * Asks GitHub whether a newer Rexo exists: at start and then every 6 hours,
 * never more often, with one plain unauthenticated GET per question and a
 * generic User-Agent. The answer is kept in the settings table; when GitHub
 * cannot be reached or asks us to wait, the last good answer stays.
 *
 * Turned off by REXO_UPDATE_CHECK=off on the server, or by the owner in the
 * admin panel (the setting under UPDATE_SETTINGS_KEY).
 */
@Injectable()
export class UpdateCheckService implements OnModuleInit, OnApplicationShutdown {
  static intervalMs = 6 * 60 * 60 * 1000;
  /** How often the API looks whether the 6 hours are up. */
  static tickMs = 10 * 60 * 1000;
  static timeoutMs = 10_000;

  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<CheckCache> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly host: HostUpdateService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    if (!this.config.updates.check) return;
    this.timer = setInterval(() => {
      void this.tick().catch((err) => log('warn', 'Could not run the update check.', { err }));
    }, UpdateCheckService.tickMs);
    this.timer.unref();
    // At start: only if the last check is 6 hours old, so restarts never ask more often.
    void this.tick().catch((err) => log('warn', 'Could not run the update check.', { err }));
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async automaticCheck(): Promise<boolean> {
    const row = await this.prisma.setting.findUnique({ where: { key: UPDATE_SETTINGS_KEY } });
    const value = row?.value;
    return !(isRecord(value) && value.automaticCheck === false);
  }

  async setAutomaticCheck(enabled: boolean): Promise<void> {
    const value = { automaticCheck: enabled } as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: UPDATE_SETTINGS_KEY }, create: { key: UPDATE_SETTINGS_KEY, value }, update: { value } });
  }

  async cache(): Promise<CheckCache> {
    const row = await this.prisma.setting.findUnique({ where: { key: CHECK_CACHE_KEY } });
    return row ? parseCache(row.value) : { ...EMPTY_CACHE };
  }

  private async save(cache: CheckCache): Promise<void> {
    const value = cache as unknown as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: CHECK_CACHE_KEY }, create: { key: CHECK_CACHE_KEY, value }, update: { value } });
  }

  /** When the next automatic check is due, or null when they are off. */
  nextCheckAt(cache: CheckCache, enabled: boolean): Date | null {
    if (!enabled) return null;
    const last = cache.attemptedAt ? Date.parse(cache.attemptedAt) : Number.NaN;
    return new Date(Number.isFinite(last) ? last + UpdateCheckService.intervalMs : Date.now());
  }

  /** Checks when automatic checks are on and the last attempt is at least 6 hours old. */
  async tick(now = Date.now()): Promise<CheckCache | null> {
    if (!this.config.updates.check || !(await this.automaticCheck())) return null;
    const cache = await this.cache();
    const last = cache.attemptedAt ? Date.parse(cache.attemptedAt) : Number.NaN;
    if (Number.isFinite(last) && now - last < UpdateCheckService.intervalMs) return null;
    return this.check();
  }

  /** Asks GitHub now. One check at a time: a second caller waits for the first. */
  check(): Promise<CheckCache> {
    this.inFlight ??= this.run().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async run(): Promise<CheckCache> {
    const previous = await this.cache();
    const attemptedAt = new Date().toISOString();
    // Recorded before asking, so even a crash half way cannot lead to asking again sooner.
    await this.save({ ...previous, attemptedAt });
    const file = await this.host.versionFile();
    const installed = this.host.installedFrom(file);
    let next: CheckCache;
    try {
      next = { ...(await this.ask(file, installed)), checkedAt: attemptedAt, attemptedAt, error: null };
    } catch (err) {
      const message = err instanceof CheckFailed ? err.message : 'GitHub could not be reached.';
      log('warn', 'The update check did not get an answer.', { reason: message });
      // The last good answer stays.
      next = { ...previous, attemptedAt, error: message };
    }
    await this.save(next);
    return next;
  }

  private async get(route: string): Promise<GitHubAnswer> {
    let response: Response;
    try {
      response = await fetch(`${this.config.updates.checkUrl}${route}`, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' },
        redirect: 'follow',
        signal: AbortSignal.timeout(UpdateCheckService.timeoutMs),
      });
    } catch {
      throw new CheckFailed('GitHub could not be reached.');
    }
    const text = await response.text().catch(() => '');
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
      throw new CheckFailed('GitHub asked Rexo to wait before asking again. The last answer is kept.');
    }
    return { status: response.status, body, headers: response.headers };
  }

  /**
   * The same choice `rexo update` makes: the newest signed release, or the
   * head of the branch while no release is published.
   */
  private async ask(file: HostVersionFile | null, installed: Installed): Promise<Pick<CheckCache, 'release' | 'branch'>> {
    const repo = file?.repository ?? DEFAULT_REPOSITORY;
    const branchName = file?.branch ?? DEFAULT_BRANCH;
    const latest = await this.get(`/repos/${repo}/releases/latest`);
    if (latest.status === 200 && isRecord(latest.body) && typeof latest.body.tag_name === 'string') {
      const tag = str(latest.body.tag_name) ?? '';
      return {
        release: {
          tag,
          name: str(latest.body.name),
          url: githubUrl(latest.body.html_url) ?? `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
          publishedAt: str(latest.body.published_at),
        },
        branch: null,
      };
    }
    if (latest.status !== 404) throw new CheckFailed(`GitHub answered with status ${latest.status}.`);
    // No release published yet. A signed install never moves to the branch,
    // so there is nothing more to ask.
    if (installed.signed) return { release: null, branch: null };

    const head = await this.get(`/repos/${repo}/commits/${encodeURIComponent(branchName)}`);
    if (head.status !== 200 || !isRecord(head.body) || typeof head.body.sha !== 'string' || !COMMIT_RE.test(head.body.sha)) {
      throw new CheckFailed(`GitHub answered with status ${head.status}.`);
    }
    const sha = head.body.sha;
    const commit = isRecord(head.body.commit) ? head.body.commit : {};
    const committer = isRecord(commit.committer) ? commit.committer : {};
    let aheadBy: number | null = null;
    let url = githubUrl(head.body.html_url) ?? `https://github.com/${repo}/commit/${sha}`;
    const base = installed.commit && COMMIT_RE.test(installed.commit) ? installed.commit : null;
    if (base && base !== sha) {
      const compare = await this.get(`/repos/${repo}/compare/${base}...${sha}`);
      if (compare.status === 200 && isRecord(compare.body) && typeof compare.body.ahead_by === 'number') {
        aheadBy = compare.body.ahead_by;
        url = githubUrl(compare.body.html_url) ?? `https://github.com/${repo}/compare/${base}...${sha}`;
      }
      // Any other answer (an installed commit GitHub does not know, say) only loses the count.
    } else if (base === sha) {
      aheadBy = 0;
    }
    const version = await this.branchVersion(repo, branchName);
    return { release: null, branch: { name: branchName, sha, url, date: str(committer.date), aheadBy, base, version } };
  }

  /**
   * The branch's VERSION file, with one more plain unauthenticated GET to
   * raw.githubusercontent.com. Null when it cannot be read or does not hold
   * a version: only the version shown is lost, never the check.
   */
  private async branchVersion(repo: string, branch: string): Promise<string | null> {
    const route = `/${repo}/${branch.split('/').map(encodeURIComponent).join('/')}/VERSION`;
    try {
      const response = await fetch(`${this.config.updates.rawUrl}${route}`, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/plain' },
        redirect: 'follow',
        signal: AbortSignal.timeout(UpdateCheckService.timeoutMs),
      });
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        return null;
      }
      const text = (await response.text()).slice(0, 200);
      const first = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
      return PRODUCT_VERSION_RE.test(first) ? first : null;
    } catch {
      return null;
    }
  }
}

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { type AppConfig, CONFIG } from '../config/config';
import {
  type HostUpdateStatus,
  type HostVersionFile,
  type Installed,
  normalizeInstalled,
  parseStatusFile,
  parseVersionFile,
  tailLines,
  type UpdaterKind,
} from './versions';

/** The only file the API writes on the host. Its content is never read there. */
export const REQUEST_FILE = 'update-request';
/** How many log lines the panel shows. */
export const LOG_LINES = 200;
/** An update that says "running" for longer than this has stopped without a word. */
export const STALE_RUNNING_MS = 3 * 60 * 60 * 1000;
const MAX_JSON_BYTES = 16 * 1024;
const MAX_LOG_BYTES = 128 * 1024;

export type OneClickReason = 'not_installed' | 'no_scheduler' | null;

export interface OneClick {
  available: boolean;
  /** not_installed: the host side is missing (installed before it existed). no_scheduler: no systemd or periodic jobs. */
  reason: OneClickReason;
  mode: Exclude<UpdaterKind, 'none'> | null;
}

export interface HostStatus {
  /** idle: nothing asked yet. requested: waiting for the host to start. */
  state: 'idle' | 'requested' | HostUpdateStatus['state'];
  from: string | null;
  to: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
  log: string[];
}

/** Reads at most `max` bytes from the end of a file. Null when it cannot be read. */
async function readTail(file: string, max: number): Promise<string | null> {
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    const length = Math.min(size, max);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** version.json in the installer's run folder, or null when there is none (installed before it existed, or no host folder). */
export async function readVersionFile(hostDir: string): Promise<HostVersionFile | null> {
  const text = await readTail(path.join(hostDir, 'version.json'), MAX_JSON_BYTES);
  return text === null ? null : parseVersionFile(text);
}

/**
 * What is installed: version.json when it names a version or a commit,
 * otherwise REXO_VERSION and REXO_COMMIT the container was started with.
 * Either may be in the older one-value form (normalizeInstalled).
 */
export function installedFrom(file: HostVersionFile | null, config: Pick<AppConfig, 'version' | 'commit'>): Installed {
  if (file?.version || file?.commit) {
    return { ...normalizeInstalled(file.version, file.commit), ref: file.ref, source: file.source, signed: file.signed };
  }
  return { ...normalizeInstalled(config.version, config.commit), ref: null, source: null, signed: false };
}

/**
 * The bridge to the host for updates from the admin panel. Reads what the
 * installer shares in its run folder (mounted read-only) and asks for an
 * update by creating one file in the one folder the API may write to. The
 * request carries nothing the host uses: it always runs a plain
 * `rexo update --yes` (installer/rexo, update-from-panel).
 */
@Injectable()
export class HostUpdateService {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  private get hostDir(): string {
    return this.config.updates.hostDir;
  }

  private get requestFile(): string {
    return path.join(this.config.updates.requestDir, REQUEST_FILE);
  }

  /** version.json, or null on a server installed before it existed. */
  versionFile(): Promise<HostVersionFile | null> {
    return readVersionFile(this.hostDir);
  }

  /** What is installed: version.json when there is one, otherwise the version the container was started with. */
  installedFrom(file: HostVersionFile | null): Installed {
    return installedFrom(file, this.config);
  }

  async oneClick(file: HostVersionFile | null): Promise<OneClick> {
    if (!file) return { available: false, reason: 'not_installed', mode: null };
    if (file.updater === 'none') return { available: false, reason: 'no_scheduler', mode: null };
    // A request folder Docker made on its own (the host side was never set
    // up) belongs to root, so the API cannot write there.
    try {
      await access(this.config.updates.requestDir, constants.W_OK);
    } catch {
      return { available: false, reason: 'not_installed', mode: null };
    }
    return { available: true, reason: null, mode: file.updater };
  }

  private async requestPending(): Promise<boolean> {
    try {
      await lstat(this.requestFile);
      return true;
    } catch {
      return false;
    }
  }

  async status(now = Date.now()): Promise<HostStatus> {
    const [statusText, logText, pending] = await Promise.all([
      readTail(path.join(this.hostDir, 'update-status.json'), MAX_JSON_BYTES),
      readTail(path.join(this.hostDir, 'update.log'), MAX_LOG_BYTES),
      this.requestPending(),
    ]);
    const file = statusText === null ? null : parseStatusFile(statusText);
    let log = logText === null ? [] : tailLines(logText, LOG_LINES + 1);
    // The first line may be cut in half by reading from the middle of the file.
    if (logText !== null && logText.length >= MAX_LOG_BYTES && log.length > 0) log = log.slice(1);
    log = log.slice(-LOG_LINES);
    const base: HostStatus = {
      state: 'idle',
      from: file?.from ?? null,
      to: file?.to ?? null,
      startedAt: file?.startedAt ?? null,
      finishedAt: file?.finishedAt ?? null,
      message: file?.message ?? null,
      log,
    };
    if (file?.state === 'running') {
      const started = file.startedAt ? Date.parse(file.startedAt) : Number.NaN;
      if (Number.isFinite(started) && now - started > STALE_RUNNING_MS) {
        return {
          ...base,
          state: 'failed',
          message: 'The update stopped reporting more than 3 hours ago. Run sudo rexo doctor on the server to check it.',
        };
      }
      return { ...base, state: 'running' };
    }
    if (pending) return { ...base, state: 'requested' };
    return file ? { ...base, state: file.state } : base;
  }

  /**
   * Asks the host to update. Writes a fixed marker plus who asked and when,
   * for anyone looking at the folder; the host only checks that the file
   * exists. Written to a temporary name and renamed, so it appears whole.
   */
  async request(requestedBy: string, requestedAt: Date): Promise<void> {
    const dir = this.config.updates.requestDir;
    const tmp = path.join(dir, `.update-request.${randomBytes(6).toString('hex')}`);
    const body = `${JSON.stringify({ request: 'update', requestedBy, requestedAt: requestedAt.toISOString() })}\n`;
    try {
      await writeFile(tmp, body, { mode: 0o600, flag: 'wx' });
      await rename(tmp, this.requestFile);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }
}

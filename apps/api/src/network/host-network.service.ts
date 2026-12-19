import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { type AppConfig, CONFIG } from '../config/config';
import { type HostIpsFile, type HostNetworkStatus, parseIpsFile, parseNetworkStatus } from './lib';
import { parseVersionFile } from '../system/versions';

/**
 * multi-ip: the bridge to the host, the same pattern as Update now
 * (src/system/host-update.service.ts). The API cannot create Docker networks
 * or restart Postfix, so it asks the host by creating one of two files in
 * the only host folder it may write to. Neither carries anything the host
 * uses: for "apply" the host reads the settings from the database itself
 * (host_network_config()) and checks every value again; "detect" only looks
 * at the host's own interfaces. installer/rexo, network-from-panel.
 */
export const APPLY_REQUEST = 'network-apply';
export const DETECT_REQUEST = 'network-detect';
export const LOG_LINES = 120;
/** An apply that says "running" for longer than this has stopped without a word. */
export const STALE_RUNNING_MS = 30 * 60 * 1000;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_LOG_BYTES = 64 * 1024;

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

export interface HostBridge {
  /** The host side exists and the request folder is writable. */
  available: boolean;
  mode: 'systemd' | 'periodic' | null;
}

@Injectable()
export class HostNetworkService {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  private get hostDir(): string {
    return this.config.updates.hostDir;
  }

  private get requestDir(): string {
    return this.config.updates.requestDir;
  }

  /** run/ips.json: the addresses the host found on its interfaces. Null before the installer wrote it. */
  async ipsFile(): Promise<HostIpsFile | null> {
    const text = await readTail(path.join(this.hostDir, 'ips.json'), MAX_JSON_BYTES);
    return text === null ? null : parseIpsFile(text);
  }

  /** run/network-status.json: how the last apply (or detection) went. */
  async statusFile(): Promise<HostNetworkStatus | null> {
    const text = await readTail(path.join(this.hostDir, 'network-status.json'), MAX_JSON_BYTES);
    return text === null ? null : parseNetworkStatus(text);
  }

  async log(): Promise<string[]> {
    const text = await readTail(path.join(this.hostDir, 'network.log'), MAX_LOG_BYTES);
    if (text === null) return [];
    let lines = text.split('\n').filter((l) => l.length > 0);
    if (text.length >= MAX_LOG_BYTES && lines.length > 0) lines = lines.slice(1);
    return lines.slice(-LOG_LINES).map((l) => l.slice(0, 500));
  }

  /**
   * Whether the host can pick up a request. The network watcher is set up
   * together with the update watcher, so version.json's "updater" says
   * which kind this server has; a request folder Docker made on its own is
   * root's and not writable.
   */
  async bridge(): Promise<HostBridge> {
    const text = await readTail(path.join(this.hostDir, 'version.json'), MAX_JSON_BYTES);
    const file = text === null ? null : parseVersionFile(text);
    const ips = await this.ipsFile();
    if (!file || file.updater === 'none' || !ips) return { available: false, mode: null };
    try {
      await access(this.requestDir, constants.W_OK);
    } catch {
      return { available: false, mode: null };
    }
    return { available: true, mode: file.updater };
  }

  async pending(kind: 'apply' | 'detect'): Promise<boolean> {
    try {
      await lstat(path.join(this.requestDir, kind === 'apply' ? APPLY_REQUEST : DETECT_REQUEST));
      return true;
    } catch {
      return false;
    }
  }

  /** "running" for too long means the host stopped without writing the outcome. */
  isStale(status: HostNetworkStatus, now = Date.now()): boolean {
    if (status.state !== 'running') return false;
    const started = status.startedAt ? Date.parse(status.startedAt) : Number.NaN;
    return Number.isFinite(started) && now - started > STALE_RUNNING_MS;
  }

  /**
   * Creates the request file: a fixed marker plus who asked and when, for
   * anyone looking at the folder. The host only checks that it exists.
   * Written to a temporary name and renamed, so it appears whole.
   */
  async request(kind: 'apply' | 'detect', requestedBy: string, requestedAt: Date): Promise<void> {
    const name = kind === 'apply' ? APPLY_REQUEST : DETECT_REQUEST;
    const tmp = path.join(this.requestDir, `.${name}.${randomBytes(6).toString('hex')}`);
    const body = `${JSON.stringify({ request: name, requestedBy, requestedAt: requestedAt.toISOString() })}\n`;
    try {
      await writeFile(tmp, body, { mode: 0o600, flag: 'wx' });
      await rename(tmp, path.join(this.requestDir, name));
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }
}

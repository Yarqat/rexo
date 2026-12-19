import { promises as fs } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';

/**
 * How much mail each mailbox holds.
 *
 * The API cannot read the mail directories (they belong to Dovecot's own
 * user), and counting files would only repeat what Dovecot already tracks
 * for quotas. So the Dovecot container writes the output of
 * `doveadm -f json quota get -A` to a shared, read-only file every few
 * minutes, replacing it atomically, and this service reads it.
 *
 * Usage is reported as unknown (null), never as 0, whenever the figures
 * cannot be trusted: the file is missing, unreadable, not valid, or has not
 * been refreshed for 30 minutes.
 */

export const USAGE_MAX_AGE_MS = 30 * 60 * 1000;
// Far above any real dump (about 150 bytes a mailbox); stops a broken writer from exhausting memory.
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const KIB_PER_MB = 1024;

export interface UsageSnapshot {
  /** When Dovecot last wrote usable figures (the file's modification time). Null when there are none. */
  updatedAt: Date | null;
  /** False when the figures are missing, broken or too old to show. */
  usable: boolean;
  /** Used storage in KiB by lowercase address. Empty unless `usable`. */
  kib: ReadonlyMap<string, number>;
}

const NOTHING: ReadonlyMap<string, number> = new Map();

/**
 * Reads the JSON `doveadm quota get -A` prints: an array of objects with the
 * string fields "username", "quota name", "type", "value", "limit" and "%".
 * Only STORAGE rows count; "value" is KiB. Returns null when the text is not
 * that kind of document at all. Single rows that make no sense are skipped.
 */
export function parseQuotaDump(text: string): Map<string, number> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const usage = new Map<string, number>();
  for (const row of parsed) {
    if (!row || typeof row !== 'object') continue;
    const { username, type, value } = row as Record<string, unknown>;
    if (typeof username !== 'string' || typeof type !== 'string' || typeof value !== 'string') continue;
    if (type.trim().toUpperCase() !== 'STORAGE') continue;
    if (!/^\d{1,15}$/.test(value.trim())) continue;
    const address = username.trim().toLowerCase();
    if (!address) continue;
    // A mailbox with more than one quota root has one row per root.
    usage.set(address, (usage.get(address) ?? 0) + Number(value.trim()));
  }
  return usage;
}

/** KiB to MB with one decimal place, as the API reports it. */
export function kibToMb(kib: number): number {
  return Math.round((kib / KIB_PER_MB) * 10) / 10;
}

interface Loaded {
  mtimeMs: number;
  size: number;
  ino: number;
  /** Null when the file exists but could not be read or understood. */
  kib: Map<string, number> | null;
}

@Injectable()
export class UsageService {
  private loaded: Loaded | null = null;
  private checkedAt = 0;
  private refreshing: Promise<void> | null = null;
  private lastProblem = '';

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  /** Current figures. Looks at the file again when it has changed since the last look. */
  async snapshot(now = Date.now()): Promise<UsageSnapshot> {
    if (now - this.checkedAt >= this.config.usageRecheckSeconds * 1000) {
      // One look at a time, however many requests arrive together.
      this.refreshing ??= this.refresh().finally(() => {
        this.refreshing = null;
        this.checkedAt = Date.now();
      });
      await this.refreshing;
    }
    const loaded = this.loaded;
    if (!loaded?.kib) return { updatedAt: null, usable: false, kib: NOTHING };
    const updatedAt = new Date(loaded.mtimeMs);
    if (now - loaded.mtimeMs > USAGE_MAX_AGE_MS) {
      this.note('stale', 'Mailbox usage figures are more than 30 minutes old and are not being shown. Check that the Dovecot container is running.');
      return { updatedAt, usable: false, kib: NOTHING };
    }
    this.note('', '');
    return { updatedAt, usable: true, kib: loaded.kib };
  }

  /** Used MB for one address, or null when unknown. */
  usedMb(snapshot: UsageSnapshot, address: string): number | null {
    if (!snapshot.usable) return null;
    const kib = snapshot.kib.get(address);
    return kib === undefined ? null : kibToMb(kib);
  }

  /** Total used MB over the given addresses, or null when the figures are not usable. */
  totalMb(snapshot: UsageSnapshot, addresses: Iterable<string>): number | null {
    if (!snapshot.usable) return null;
    let kib = 0;
    for (const address of addresses) kib += snapshot.kib.get(address) ?? 0;
    return kibToMb(kib);
  }

  private async refresh(): Promise<void> {
    const file = this.config.usageFile;
    let stat;
    try {
      stat = await fs.stat(file);
    } catch (err) {
      this.loaded = null;
      const code = (err as NodeJS.ErrnoException).code ?? 'unknown';
      this.note(`missing:${code}`, 'Mailbox usage figures are not available: the usage file cannot be opened.', { file, code });
      return;
    }
    // Dovecot replaces the file by renaming a new one over it, so a change
    // always shows as a new file (inode), usually with a new time and size too.
    if (
      this.loaded &&
      this.loaded.mtimeMs === stat.mtimeMs &&
      this.loaded.size === stat.size &&
      this.loaded.ino === stat.ino
    ) {
      return;
    }

    let kib: Map<string, number> | null = null;
    if (stat.isFile() && stat.size <= MAX_FILE_BYTES) {
      try {
        kib = parseQuotaDump(await fs.readFile(file, 'utf8'));
      } catch {
        kib = null;
      }
    }
    this.loaded = { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino, kib };
    if (!kib) {
      this.note(`unreadable:${stat.mtimeMs}`, 'Mailbox usage figures are not available: the usage file is not in the expected format.', { file });
    }
  }

  /** Logs a problem once when it starts, not on every request. */
  private note(key: string, message: string, fields: Record<string, unknown> = {}): void {
    if (key === this.lastProblem) return;
    this.lastProblem = key;
    if (key) log('warn', message, fields);
    else log('info', 'Mailbox usage figures are available again.');
  }
}

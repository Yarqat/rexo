import { generateKeyPair } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { DkimKey, Prisma } from '@prisma/client';
import { randomHex, SecretBox } from '../common/crypto';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';

const generateKeyPairAsync = promisify(generateKeyPair);

export const DKIM_OVERLAP_DAYS = 7;
const KEY_MODE = 0o640;
const MAP_MODE = 0o644;

type Db = PrismaService | Prisma.TransactionClient;

export interface GeneratedKey {
  publicKey: string;
  privateKeyEnc: string;
}

/** `rexo` + year + month in UTC, e.g. rexo202612 (CONTRACTS.md section 5). */
export function selectorFor(date: Date, taken: readonly string[] = []): string {
  const base = `rexo${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  if (!taken.includes(base)) return base;
  // A second rotation in the same month needs a different DNS name, or the
  // new key would overwrite the record the old key still depends on.
  for (const suffix of 'bcdefghijklmnopqrstuvwxyz') {
    if (!taken.includes(base + suffix)) return base + suffix;
  }
  return `${base}x${randomHex(3)}`;
}

/**
 * Which key Rspamd should sign with.
 *
 * After a rotation the new key's DNS record does not exist yet. Signing with
 * it straight away would break DKIM for every message until the administrator
 * publishes the record. So the previous key keeps signing until a DNS check
 * sees the new record (publishedAt), or until the previous key is deleted at
 * the end of the overlap.
 */
export function pickSigningKey<T extends Pick<DkimKey, 'current' | 'publishedAt' | 'retireAt' | 'createdAt'>>(
  keys: readonly T[],
): T | null {
  const current = keys.find((k) => k.current) ?? null;
  if (current?.publishedAt) return current;
  const previous = keys.filter((k) => !k.current).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  // Prefer the newest old key known to be in DNS. If none was ever confirmed
  // (nobody opened the DNS screen), the oldest has had the longest to be published.
  return previous.find((k) => k.publishedAt) ?? previous[previous.length - 1] ?? current;
}

// --- campaigns: sending subdomains keep their own keys in another table ---
/** Keys of a signing domain that is not a row in `domains` (see registerSource). */
export interface ExtraDkimDomain {
  name: string;
  keys: Array<Pick<DkimKey, 'selector' | 'privateKeyEnc' | 'current' | 'publishedAt' | 'retireAt' | 'createdAt'>>;
}
export type ExtraDkimSource = () => Promise<ExtraDkimDomain[]>;

export function dkimRecordValue(publicKey: string): string {
  return `v=DKIM1; k=rsa; p=${publicKey}`;
}

@Injectable()
export class DkimService implements OnModuleInit, OnModuleDestroy {
  private readonly box: SecretBox;
  private timer: NodeJS.Timeout | null = null;
  // File writes are serialised: two syncs interleaving could publish a map
  // that names a key file the other one has just removed.
  private queue: Promise<void> = Promise.resolve();
  // campaigns: more signing domains written into the same key files and maps.
  private readonly extraSources: ExtraDkimSource[] = [];

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {
    this.box = new SecretBox(config.secretKey);
  }

  async onModuleInit(): Promise<void> {
    // The database is the source of truth; files are rebuilt from it at start
    // so a lost or restored volume heals itself.
    await this.maintain();
    this.timer = setInterval(() => void this.maintain(), 60 * 60 * 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async maintain(): Promise<void> {
    try {
      await this.purgeExpired();
      await this.syncFiles();
    } catch (err) {
      log('error', 'DKIM key files could not be written. Outgoing mail may not be signed until this is fixed.', {
        dir: this.config.dkimDir,
        err,
      });
    }
  }

  async generate(): Promise<GeneratedKey> {
    const pair = await generateKeyPairAsync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'der' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    return {
      publicKey: pair.publicKey.toString('base64'),
      privateKeyEnc: this.box.seal('dkim', pair.privateKey),
    };
  }

  /** First key for a new domain. Call `syncFiles()` after the transaction commits. */
  async createInitial(db: Db, domainId: string, key: GeneratedKey, now = new Date()): Promise<DkimKey> {
    return db.dkimKey.create({
      data: { domainId, selector: selectorFor(now), publicKey: key.publicKey, privateKeyEnc: key.privateKeyEnc, current: true },
    });
  }

  /** Makes a new current key; the old one is kept for the overlap period. */
  async rotate(db: Db, domainId: string, key: GeneratedKey, now = new Date()): Promise<{ created: DkimKey; previous: DkimKey | null; previousExpiresAt: Date | null }> {
    const existing = await db.dkimKey.findMany({ where: { domainId } });
    const previous = existing.find((k) => k.current) ?? null;
    const retireAt = new Date(now.getTime() + DKIM_OVERLAP_DAYS * 24 * 3600 * 1000);
    if (previous) {
      await db.dkimKey.update({ where: { id: previous.id }, data: { current: false, retireAt } });
    }
    const created = await db.dkimKey.create({
      data: {
        domainId,
        selector: selectorFor(now, existing.map((k) => k.selector)),
        publicKey: key.publicKey,
        privateKeyEnc: key.privateKeyEnc,
        current: true,
      },
    });
    return { created, previous, previousExpiresAt: previous ? retireAt : null };
  }

  /** Records that the current key's DNS record has been seen. Returns true when that changed anything. */
  async markPublished(keyId: string): Promise<boolean> {
    const result = await this.prisma.dkimKey.updateMany({
      where: { id: keyId, publishedAt: null },
      data: { publishedAt: new Date() },
    });
    return result.count > 0;
  }

  async purgeExpired(now = new Date()): Promise<number> {
    const result = await this.prisma.dkimKey.deleteMany({ where: { current: false, retireAt: { lt: now } } });
    return result.count;
  }

  /**
   * Adds signing domains kept outside `domains` (campaign sending subdomains)
   * to the key files and maps. Keys are sealed with the same 'dkim' purpose.
   * A name that is also a row in `domains` is skipped: that row wins.
   */
  registerSource(source: ExtraDkimSource): void {
    this.extraSources.push(source);
  }

  /** Rebuilds key files and both maps from the database. Safe to call at any time. */
  syncFiles(): Promise<void> {
    const run = this.queue.then(() => this.writeFiles());
    // Keep the chain alive after a failure so later syncs still run.
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** `syncFiles` for callers whose own work has already been committed. */
  async syncFilesQuietly(): Promise<void> {
    try {
      await this.syncFiles();
    } catch (err) {
      log('error', 'DKIM key files could not be written. They will be retried within the hour.', {
        dir: this.config.dkimDir,
        err,
      });
    }
  }

  private async writeAtomic(file: string, content: string, mode: number): Promise<void> {
    const tmp = `${file}.tmp-${process.pid}-${randomHex(4)}`;
    try {
      await fs.writeFile(tmp, content, { mode, flag: 'wx' });
      // writeFile's mode is filtered by the umask; set it explicitly.
      await fs.chmod(tmp, mode);
      await fs.rename(tmp, file);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
  }

  private async writeFiles(): Promise<void> {
    const dir = this.config.dkimDir;
    await fs.mkdir(dir, { recursive: true });

    const domains: ExtraDkimDomain[] = (
      await this.prisma.domain.findMany({
        select: { name: true, dkimKeys: true },
        orderBy: { name: 'asc' },
      })
    ).map((d) => ({ name: d.name, keys: d.dkimKeys }));
    const own = new Set(domains.map((d) => d.name));
    for (const source of this.extraSources) {
      for (const extra of await source()) {
        if (!own.has(extra.name)) domains.push({ name: extra.name, keys: extra.keys });
      }
    }

    const wanted = new Set<string>();
    const selectors: string[] = [];
    const paths: string[] = [];

    for (const domain of domains) {
      for (const key of domain.keys) {
        const fileName = `${domain.name}.${key.selector}.key`;
        wanted.add(fileName);
        const target = path.join(dir, fileName);
        const pem = this.box.open('dkim', key.privateKeyEnc);
        const existing = await fs.readFile(target, 'utf8').catch(() => null);
        if (existing !== pem) await this.writeAtomic(target, pem, KEY_MODE);
        else await fs.chmod(target, KEY_MODE);
      }
      const signing = pickSigningKey(domain.keys);
      if (signing) {
        selectors.push(`${domain.name} ${signing.selector}`);
        paths.push(`${domain.name} ${path.posix.join(this.config.dkimMapDir, `${domain.name}.${signing.selector}.key`)}`);
      }
    }

    // Maps go last and are replaced whole, so Rspamd never reads a map that
    // points at a key file which is not there yet.
    await this.writeAtomic(path.join(dir, 'selectors.map'), selectors.length ? selectors.join('\n') + '\n' : '', MAP_MODE);
    await this.writeAtomic(path.join(dir, 'paths.map'), paths.length ? paths.join('\n') + '\n' : '', MAP_MODE);

    // Only after the maps stopped naming them are old key files removed.
    for (const entry of await fs.readdir(dir)) {
      const stale = entry.endsWith('.key') && !wanted.has(entry);
      const leftoverTmp = /\.tmp-\d+-[0-9a-f]+$/.test(entry);
      if (stale || leftoverTmp) await fs.rm(path.join(dir, entry), { force: true });
    }
  }
}

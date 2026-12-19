import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { HostUpdateService } from './host-update.service';
import { installedLabel } from './versions';

export const NEWS_KEY = 'system.release_news';
export const NEWS_TIMEOUT_MS = 5000;
// The same checks the installer makes (installer/install.sh, Release news):
// what the website accepts.
const NEWS_EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const NEWS_VERSION_RE = /^[A-Za-z0-9._+-]{1,64}$/;

export interface NewsState {
  /** The address last signed up from this server, or null. */
  email: string | null;
  /** When it was sent, or tried. */
  at: string | null;
  /** sent: rexo.email took it. failed: it could not be sent (it is not tried again on its own). */
  status: 'sent' | 'failed' | null;
}

export function validNewsEmail(email: string): boolean {
  return email.length <= 254 && NEWS_EMAIL_RE.test(email);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Security alerts and release news from rexo.email, only for an owner who
 * asks: the sign-up sends the address and the Rexo version, nothing else.
 * Tried once, with a short timeout; the outcome is kept here and in the
 * event log, and never retried on its own.
 */
@Injectable()
export class NewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly host: HostUpdateService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async state(): Promise<NewsState> {
    const row = await this.prisma.setting.findUnique({ where: { key: NEWS_KEY } });
    const v = row?.value;
    if (!isRecord(v)) return { email: null, at: null, status: null };
    return {
      email: typeof v.email === 'string' ? v.email : null,
      at: typeof v.at === 'string' ? v.at : null,
      status: v.status === 'sent' || v.status === 'failed' ? v.status : null,
    };
  }

  /** Sends one sign-up. Never throws: the outcome is returned, stored and logged. */
  async signup(email: string): Promise<NewsState> {
    const address = email.trim().toLowerCase();
    const at = new Date().toISOString();
    let status: 'sent' | 'failed' = 'failed';
    let reason = '';
    if (!validNewsEmail(address)) {
      reason = 'The address has characters the sign-up does not accept.';
    } else {
      // The product version (1.0.0); the short commit only when that is all that is known.
      const from = this.host.installedFrom(await this.host.versionFile());
      const installed = from.version ?? installedLabel(from);
      const version = NEWS_VERSION_RE.test(installed) ? installed : 'unknown';
      try {
        const res = await fetch(`${this.config.updates.newsUrl}/signup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: address, version }),
          redirect: 'error',
          signal: AbortSignal.timeout(NEWS_TIMEOUT_MS),
        });
        if (res.ok) status = 'sent';
        else reason = `rexo.email answered with status ${res.status}.`;
        await res.body?.cancel().catch(() => undefined);
      } catch {
        reason = 'rexo.email could not be reached.';
      }
    }
    const next: NewsState = { email: address, at, status };
    try {
      const value = next as unknown as Prisma.InputJsonValue;
      await this.prisma.setting.upsert({ where: { key: NEWS_KEY }, create: { key: NEWS_KEY, value }, update: { value } });
    } catch (err) {
      log('warn', 'Could not save the release news sign-up.', { err });
    }
    if (status === 'sent') {
      await this.events.emitQuietly('system.release_news_signed_up', { email: address });
    } else {
      log('warn', 'The release news sign-up was not sent.', { reason });
      await this.events.emitQuietly('system.release_news_failed', { email: address, reason });
    }
    return next;
  }
}

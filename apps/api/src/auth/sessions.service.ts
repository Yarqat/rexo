import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { log } from '../common/logger';
import type { Admin, AdminRole, Session } from '@prisma/client';
import type { CookieOptions, Response } from 'express';
import { randomToken, sha256 } from '../common/crypto';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';
import { CampaignsSwitch } from '../campaigns-switch/campaigns-switch.service';
import { LINKED_MAILBOX_STATUS, type LinkedMailboxStatus, linkedMailboxAllows } from './mailbox-sign-in';

export const SESSION_COOKIE = 'rexo_session';
export const CSRF_COOKIE = 'rexo_csrf';
export const CSRF_HEADER = 'x-rexo-csrf';

export interface NewSession {
  id: string;
  token: string;
  csrf: string;
  expiresAt: Date;
}

export type SessionWithAdmin = Session & { admin: Admin & { roles: AdminRole[]; mailbox: LinkedMailboxStatus | null } };

@Injectable()
export class SessionsService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly campaigns: CampaignsSwitch,
  ) {}

  onModuleInit(): void {
    // Expired rows are already refused when presented; this only keeps the table small.
    this.timer = setInterval(() => {
      this.purgeExpired().catch((err: unknown) => log('warn', 'Could not remove expired sessions.', { err }));
    }, 60 * 60 * 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async create(adminId: string, ip: string | null, userAgent: string | null): Promise<NewSession> {
    const token = randomToken(32);
    const csrf = randomToken(24);
    const expiresAt = new Date(Date.now() + this.config.sessionMaxHours * 3600 * 1000);
    const row = await this.prisma.session.create({
      data: {
        adminId,
        tokenHash: sha256(token),
        csrfHash: sha256(csrf),
        ip,
        userAgent: userAgent ? userAgent.slice(0, 300) : null,
        expiresAt,
      },
    });
    return { id: row.id, token, csrf, expiresAt };
  }

  /** Returns the live session for a cookie value, or null. Expired sessions are removed. */
  async resolve(token: string): Promise<SessionWithAdmin | null> {
    if (!token || token.length > 200) return null;
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: sha256(token) },
      include: { admin: { include: { roles: true, mailbox: { select: LINKED_MAILBOX_STATUS } } } },
    });
    if (!session) return null;

    const now = Date.now();
    const idleLimit = session.lastSeenAt.getTime() + this.config.sessionIdleMinutes * 60 * 1000;
    // An account that signs in with its mailbox loses the panel the moment
    // the mailbox could no longer sign in to webmail.
    if (
      session.expiresAt.getTime() <= now ||
      idleLimit <= now ||
      session.admin.disabled ||
      !linkedMailboxAllows(session.admin)
    ) {
      await this.prisma.session.deleteMany({ where: { id: session.id } });
      return null;
    }
    // An account with campaign access only has nothing to use while marketing
    // is off: its sessions answer as signed out, and signing in is refused.
    if (!(await this.campaigns.allowsSignIn(session.admin.roles))) return null;
    // Writing on every request would be wasteful; a minute's precision is enough for an idle timeout.
    if (now - session.lastSeenAt.getTime() > 60 * 1000) {
      await this.prisma.session.updateMany({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } });
    }
    return session;
  }

  async revoke(sessionId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { id: sessionId } });
  }

  async revokeAllForAdmin(adminId: string, exceptSessionId?: string | null): Promise<void> {
    await this.prisma.session.deleteMany({
      where: { adminId, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    });
  }

  async purgeExpired(): Promise<void> {
    const idleCutoff = new Date(Date.now() - this.config.sessionIdleMinutes * 60 * 1000);
    await this.prisma.session.deleteMany({
      where: { OR: [{ expiresAt: { lt: new Date() } }, { lastSeenAt: { lt: idleCutoff } }] },
    });
  }

  private cookieBase(): CookieOptions {
    return { secure: this.config.cookieSecure, sameSite: 'lax', path: '/' };
  }

  setCookies(res: Response, session: NewSession): void {
    const maxAge = Math.max(0, session.expiresAt.getTime() - Date.now());
    res.cookie(SESSION_COOKIE, session.token, { ...this.cookieBase(), httpOnly: true, maxAge });
    // Readable by the admin panel's JavaScript on purpose: it copies the value into X-Rexo-CSRF.
    res.cookie(CSRF_COOKIE, session.csrf, { ...this.cookieBase(), httpOnly: false, maxAge });
  }

  clearCookies(res: Response): void {
    res.clearCookie(SESSION_COOKIE, { ...this.cookieBase(), httpOnly: true });
    res.clearCookie(CSRF_COOKIE, { ...this.cookieBase(), httpOnly: false });
  }
}

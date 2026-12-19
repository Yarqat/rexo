import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AdminRoleKind } from '@prisma/client';
import type { Response } from 'express';
import { safeEqual, sha256 } from '../common/crypto';
import { forbidden, unauthorized } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import { INTERNAL_KEY, InternalGuard } from '../internal/internal.guard';
import { Actor, type RexoRequest } from './actor';
import { OWN_ACCOUNT_KEY, PUBLIC_KEY, ROLES_KEY, SESSION_ONLY_KEY } from './decorators';
import { RateLimiter } from './rate-limit';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE, SessionsService } from './sessions.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const API_TOKEN_PREFIX = 'rexo_';

/**
 * The single gate in front of every controller.
 *
 * Deny by default: a route is refused unless it is marked @Public, or it
 * names the roles that may call it with @Roles and the caller holds one.
 * Which organisation's data the caller then sees is decided separately, in
 * the services, from the Actor this guard attaches to the request.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiter,
    private readonly internal: InternalGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    // Webmail's internal routes never accept an admin session or API token
    // (and so need no CSRF header); they are admitted by InternalGuard only.
    if (this.reflector.getAllAndOverride<boolean>(INTERNAL_KEY, targets)) return this.internal.canActivate(context);
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<RexoRequest>();
    const res = http.getResponse<Response>();

    const actor = await this.authenticate(req, res);
    req.actor = actor;

    const sessionOnly = this.reflector.getAllAndOverride<boolean>(SESSION_ONLY_KEY, targets);
    if (sessionOnly && actor.via !== 'session') {
      throw forbidden('This can only be done while signed in to the admin panel, not with an API token.', 'session_required');
    }

    const roles = this.reflector.getAllAndOverride<AdminRoleKind[] | undefined>(ROLES_KEY, targets);
    // No @Roles at all means the author forgot to decide. Refuse.
    if (!roles) throw forbidden();
    // An empty list means "any signed-in administrator".
    if (roles.length > 0 && !actor.hasAnyRole(roles)) throw forbidden();
    // ...except an account with campaign access only: of those routes it
    // reaches just its own sign-in, profile and security (@OwnAccount).
    // Everything else it may use names campaign_manager in @Roles.
    if (roles.length === 0 && actor.campaignOnly && !this.reflector.getAllAndOverride<boolean>(OWN_ACCOUNT_KEY, targets)) {
      throw forbidden();
    }
    return true;
  }

  private async authenticate(req: RexoRequest, res: Response): Promise<Actor> {
    const header = req.headers.authorization;
    if (typeof header === 'string' && header.length > 0) {
      return this.authenticateToken(header, req, res);
    }

    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    const cookie = cookies[SESSION_COOKIE];
    if (typeof cookie !== 'string' || !cookie) throw unauthorized();
    const session = await this.sessions.resolve(cookie);
    if (!session) throw unauthorized('Your session has ended. Sign in again.', 'session_expired');

    if (!SAFE_METHODS.has(req.method.toUpperCase())) {
      // Double submit: the header must equal the readable cookie, and both
      // must be the token issued with this session. Another site can make
      // the browser send the cookies but cannot read them to set the header.
      const sent = req.headers[CSRF_HEADER];
      const csrfCookie = cookies[CSRF_COOKIE];
      const valid =
        typeof sent === 'string' &&
        sent.length > 0 &&
        typeof csrfCookie === 'string' &&
        safeEqual(sent, csrfCookie) &&
        safeEqual(sha256(sent), session.csrfHash);
      if (!valid) {
        throw forbidden(
          'This request could not be confirmed as coming from the admin panel. Reload the page and try again.',
          'csrf_failed',
        );
      }
    }

    return new Actor(
      session.admin.id,
      session.admin.email,
      session.admin.name,
      session.admin.roles.map((r) => ({ role: r.role, organizationId: r.organizationId, domainId: r.domainId })),
      'session',
      session.id,
      null,
    );
  }

  private async authenticateToken(header: string, req: RexoRequest, res: Response): Promise<Actor> {
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    const value = match?.[1] ?? '';
    const invalid = unauthorized('This API token is not valid. Create a new one in the admin panel.', 'invalid_token');
    if (!value.startsWith(API_TOKEN_PREFIX) || value.length > 200) throw invalid;

    const token = await this.prisma.apiToken.findUnique({
      where: { tokenHash: sha256(value) },
      include: { admin: { include: { roles: true } } },
    });
    if (!token || token.admin.disabled) throw invalid;
    // API tokens never carry campaign access: an account that has nothing
    // else (or signs in with a mailbox) cannot use one at all, and other
    // accounts' tokens act without their campaign_manager roles.
    const tokenRoles = token.admin.roles.filter((r) => r.role !== 'campaign_manager');
    if (token.admin.mailboxId !== null || (token.admin.roles.length > 0 && tokenRoles.length === 0)) throw invalid;
    if (token.expiresAt && token.expiresAt.getTime() <= Date.now()) {
      throw unauthorized('This API token has expired. Create a new one in the admin panel.', 'token_expired');
    }

    req.tokenRateKey = token.id;
    await this.limiter.token(token.id, res);

    if (!token.lastUsedAt || Date.now() - token.lastUsedAt.getTime() > 60 * 1000) {
      await this.prisma.apiToken.updateMany({ where: { id: token.id }, data: { lastUsedAt: new Date() } });
    }

    return new Actor(
      token.admin.id,
      token.admin.email,
      token.admin.name,
      tokenRoles.map((r) => ({ role: r.role, organizationId: r.organizationId, domainId: r.domainId })),
      'token',
      null,
      token.id,
    );
  }
}

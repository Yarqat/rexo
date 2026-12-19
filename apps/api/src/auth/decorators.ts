import { applyDecorators, createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';
import type { AdminRoleKind } from '@prisma/client';
import { unauthorized } from '../common/errors';
import type { Actor, RexoRequest } from './actor';

export const PUBLIC_KEY = 'rexo:public';
export const ROLES_KEY = 'rexo:roles';
export const SESSION_ONLY_KEY = 'rexo:session-only';
export const AUTH_RATE_KEY = 'rexo:auth-rate';

/** No sign-in needed. Without this (or @Roles) a route answers 401/403. */
export const Public = (): MethodDecorator & ClassDecorator =>
  // The extension lets the OpenAPI document mark the route as needing no credentials.
  applyDecorators(SetMetadata(PUBLIC_KEY, true), ApiExtension('x-public', true));

/** Roles allowed to call the route. A route with no @Roles is refused. */
export const Roles = (...roles: AdminRoleKind[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);

/** Any signed-in administrator, whatever their role (even none). */
export const Authenticated = (): MethodDecorator & ClassDecorator => SetMetadata(ROLES_KEY, []);

export const ALL_ROLES:AdminRoleKind[] = ['owner', 'org_admin', 'domain_admin'];

export const OWN_ACCOUNT_KEY = 'rexo:own-account';

/**
 * The caller's own sign-in, profile or security, open to every signed-in
 * account. An @Authenticated route without this refuses an account that
 * only has campaign access (see AccessGuard).
 */
export const OwnAccount = (): MethodDecorator & ClassDecorator => SetMetadata(OWN_ACCOUNT_KEY, true);

/** Must be called from a browser session, not with an API token. */
export const SessionOnly = (): MethodDecorator & ClassDecorator => SetMetadata(SESSION_ONLY_KEY, true);

/** Applies the stricter per-IP limit used for sign-in and setup. */
export const AuthRateLimit = (): MethodDecorator & ClassDecorator => SetMetadata(AUTH_RATE_KEY, true);

export const OWN_RATE_KEY = 'rexo:own-rate';

/**
 * Skips the per-IP limit because the route limits itself: provider webhooks
 * (campaign send through), which arrive in bursts from a few shared
 * addresses and are counted per endpoint, with the per-IP limit applied to
 * requests for endpoints that do not exist.
 */
export const OwnRateLimit = (): MethodDecorator & ClassDecorator => SetMetadata(OWN_RATE_KEY, true);

export interface RequestContext {
  ip: string;
  requestId: string;
  userAgent: string | null;
}

/** Where the request came from, for audit rows and throttling. */
export const ReqCtx = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestContext => {
  const req = ctx.switchToHttp().getRequest<RexoRequest>();
  const ua = req.headers['user-agent'];
  return {
    ip: req.ip ?? req.socket.remoteAddress ?? 'unknown',
    requestId: req.requestId,
    userAgent: typeof ua === 'string' ? ua : null,
  };
});

export const CurrentActor =createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const req = ctx.switchToHttp().getRequest<RexoRequest>();
  if (!req.actor) throw unauthorized();
  return req.actor;
});

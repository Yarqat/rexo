import { applyDecorators, Controller, createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { RexoRequest } from '../auth/actor';
import { unauthorized } from '../common/errors';
import { INTERNAL_KEY } from './internal.guard';
import type { MailboxActor } from './mailbox-actor';

/**
 * Declares a controller for webmail's internal API: served under
 * /api/v1/internal/<path>, admitted by InternalGuard (shared token plus a
 * mailbox that can sign in) instead of an admin session, and left out of the
 * public OpenAPI document. Use it instead of @Controller.
 *
 *   @InternalController('ai')
 *   export class AiInternalController { ... }
 */
export const InternalController = (path = ''): ClassDecorator =>
  applyDecorators(
    Controller(path ? `internal/${path.replace(/^\/+/, '')}` : 'internal'),
    SetMetadata(INTERNAL_KEY, true),
    ApiExcludeController(),
  );

/** The mailbox the internal request is made for. Only valid inside an @InternalController. */
export const MailboxUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): MailboxActor => {
  const req = ctx.switchToHttp().getRequest<RexoRequest>();
  if (!req.mailbox) throw unauthorized();
  return req.mailbox;
});

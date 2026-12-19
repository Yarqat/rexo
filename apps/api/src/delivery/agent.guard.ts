import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { RexoRequest } from '../auth/actor';
import { safeEqual } from '../common/crypto';
import { unauthorized } from '../common/errors';
import { type AppConfig, CONFIG } from '../config/config';

/**
 * Admits the delivery agent in the Postfix container.
 *
 * It presents REXO_QUEUE_AGENT_TOKEN, the secret the API and the Postfix
 * container already share (the API uses it to call the queue agent). That
 * token is enough to report delivery results and nothing else: it is not an
 * admin credential and not the webmail token, so a compromised Postfix
 * container cannot read anyone's data or act for a mailbox through it.
 * The route lives under /api/v1/internal/, which Caddy refuses from outside.
 */
@Injectable()
export class DeliveryAgentGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<RexoRequest>();
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(\S+)$/.exec(header) : null;
    const token = match?.[1] ?? '';
    if (!this.config.queueAgentToken || !token || !safeEqual(token, this.config.queueAgentToken)) {
      throw unauthorized('This request did not come from the Postfix delivery agent.', 'invalid_agent_token');
    }
    return true;
  }
}

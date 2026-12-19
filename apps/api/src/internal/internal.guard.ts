import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { RexoRequest } from '../auth/actor';
import { safeEqual } from '../common/crypto';
import { forbidden, tooManyRequests, unauthorized } from '../common/errors';
import { log } from '../common/logger';
import { type AppConfig, CONFIG } from '../config/config';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import type { MailboxActor } from './mailbox-actor';

/** Header carrying REXO_INTERNAL_TOKEN. */
export const INTERNAL_TOKEN_HEADER = 'x-rexo-internal-token';
/** Header carrying the signed-in mailbox address, which webmail has already verified. */
export const MAILBOX_HEADER = 'x-rexo-mailbox';
/** Route metadata set by @InternalController; AccessGuard hands such routes to InternalGuard. */
export const INTERNAL_KEY = 'rexo:internal';

const ADDRESS_RE = /^[^\s@]{1,64}@[^\s@]{1,253}$/;
const WINDOW_SECONDS = 60;

interface MailboxRow {
  id: string;
  domain_id: string;
  organization_id: string;
  address: string;
}

/**
 * Admits webmail's calls to /api/v1/internal/* on behalf of one mailbox.
 *
 * The shared token proves the call comes from webmail (Caddy also refuses
 * these paths from outside). The mailbox must be one that can sign in right
 * now, decided by the same `mail_mailboxes` view Dovecot uses, so a mailbox
 * that was suspended, or whose domain or organisation was suspended or is
 * unverified, loses access here at the same moment it loses IMAP. These
 * routes serve webmail only, so they follow the webmail sign-in switch
 * (can_webmail), not the one for mail apps.
 *
 * AccessGuard runs this for every route declared with @InternalController,
 * so it never needs to be added with @UseGuards.
 */
@Injectable()
export class InternalGuard implements CanActivate {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RexoRequest>();
    req.mailbox = await this.authenticate(req);
    return true;
  }

  async authenticate(req: RexoRequest): Promise<MailboxActor> {
    if (!this.config.internalToken) {
      throw unauthorized(
        'The internal API is not set up on this server. Add REXO_INTERNAL_TOKEN to /opt/rexo/.env (run "rexo update") and restart Rexo.',
        'internal_api_unavailable',
      );
    }
    const token = req.headers[INTERNAL_TOKEN_HEADER];
    if (typeof token !== 'string' || !safeEqual(token, this.config.internalToken)) {
      throw unauthorized('This request did not come from webmail.', 'invalid_internal_token');
    }

    const raw = req.headers[MAILBOX_HEADER];
    const address = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!ADDRESS_RE.test(address)) {
      throw unauthorized('The request did not say which mailbox it is for.', 'mailbox_required');
    }

    const rows = await this.prisma.$queryRaw<MailboxRow[]>`
      SELECT m."id"::text AS "id", m."domain_id"::text AS "domain_id",
             d."organization_id"::text AS "organization_id", m."address"
      FROM "mail_mailboxes" v
      JOIN "mailboxes" m ON m."address" = v."email"
      JOIN "domains" d ON d."id" = m."domain_id"
      WHERE v."email" = ${address} AND v."can_webmail"
      LIMIT 1`;
    const row = rows[0];
    if (!row) {
      throw forbidden('This mailbox cannot sign in at the moment. Ask your administrator.', 'mailbox_unavailable');
    }

    await this.limit(row.id);
    return { address: row.address, mailboxId: row.id, domainId: row.domain_id, organizationId: row.organization_id };
  }

  /** Every webmail user shares webmail's address, so internal calls are limited per mailbox instead of per IP. */
  private async limit(mailboxId: string): Promise<void> {
    let result: { count: number; ttl: number };
    try {
      result = await this.redis.hit(`rl:mailbox:${mailboxId}`, WINDOW_SECONDS);
    } catch (err) {
      log('warn', 'Rate limit check skipped because Redis did not answer.', { err });
      return;
    }
    if (result.count > this.config.rateLimitTokenPerMinute) {
      throw tooManyRequests('Too many requests from this mailbox. Wait a moment and try again.', result.ttl);
    }
  }
}

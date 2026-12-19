import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { toAdminProfile, toRoleDto } from '../auth/auth.dto';
import type { RequestContext } from '../auth/decorators';
import { PasswordsService } from '../auth/passwords.service';
import { type NewSession, SessionsService } from '../auth/sessions.service';
import { safeEqual } from '../common/crypto';
import { ApiError, conflict, validationFailed } from '../common/errors';
import { log } from '../common/logger';
import { slugify } from '../common/names';
import { NewsService } from '../system/news.service';
import { type AppConfig, CONFIG } from '../config/config';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type { BootstrapDto, BootstrapResultDto } from './setup.dto';

// Arbitrary constant; only has to be the same in every API process.
const BOOTSTRAP_LOCK_ID = 7310455;

const alreadyDone = (): ApiError =>
  conflict('setup_already_done', 'This server has already been set up. Sign in with the owner account instead.');

@Injectable()
export class SetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordsService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly news: NewsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async needsSetup(): Promise<boolean> {
    const [used, owners] = await Promise.all([
      this.prisma.bootstrap.count(),
      this.prisma.adminRole.count({ where: { role: 'owner' } }),
    ]);
    return used === 0 && owners === 0;
  }

  async bootstrap(dto: BootstrapDto, ctx: RequestContext): Promise<{ result: BootstrapResultDto; session: NewSession }> {
    // Answer "already set up" before looking at the token, so a finished
    // server never confirms or denies a guessed token.
    if (!(await this.needsSetup())) throw alreadyDone();

    if (!this.config.bootstrapToken) {
      throw new ApiError(
        403,
        'setup_token_missing',
        'This server has no setup token, so it cannot be set up from the browser. Set REXO_BOOTSTRAP_TOKEN in /opt/rexo/.env and restart Rexo.',
      );
    }
    if (!safeEqual(dto.token.trim(), this.config.bootstrapToken)) {
      await this.audit.recordQuietly({ action: 'setup.bootstrap_failed', actorLabel: 'setup', details: { reason: 'bad_token' } }, ctx);
      throw new ApiError(
        403,
        'invalid_setup_token',
        'The setup token is not correct. Run "rexo setup-link" on the server to see the right one.',
        { token: 'This setup token is not correct.' },
      );
    }

    const name = dto.name.trim();
    const organizationName = dto.organizationName.trim();
    const email = dto.email.trim().toLowerCase();
    const fields: Record<string, string> = {};
    if (!name) fields.name = 'Enter your name.';
    if (!organizationName) fields.organizationName = 'Enter a name for your organisation.';
    if (Object.keys(fields).length) throw validationFailed(fields);
    this.passwords.checkPolicy(dto.password, 'admin');
    const passwordHash = await this.passwords.hashAdminPassword(dto.password);

    const created = await this.prisma.$transaction(async (tx) => {
      // Two setup requests at once must not both win. The lock makes the
      // second wait, and the re-check below then sees the first one's rows.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK_ID})`;
      const [used, owners] = await Promise.all([
        tx.bootstrap.count(),
        tx.adminRole.count({ where: { role: 'owner' } }),
      ]);
      if (used > 0 || owners > 0) throw alreadyDone();

      const organization = await tx.organization.create({
        data: { name: organizationName, slug: slugify(organizationName) },
      });
      const admin = await tx.admin.create({
        data: { email, name, passwordHash, lastLoginAt: new Date(), roles: { create: [{ role: 'owner' }] } },
        include: { roles: true },
      });
      await tx.bootstrap.create({ data: { adminId: admin.id, ip: ctx.ip } });
      await this.audit.record(
        {
          action: 'setup.bootstrap',
          actorLabel: email,
          actorId: admin.id,
          targetType: 'admin',
          targetId: admin.id,
          target: email,
          organizationId: organization.id,
          details: { organization: organization.name },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'admin.created',
        { adminId: admin.id, email, roles: ['owner'] },
        // An owner is server-wide, not part of one organisation.
        {},
        tx,
      );
      return { admin, organization };
    });

    const session = await this.sessions.create(created.admin.id, ctx.ip, ctx.userAgent);
    // Asked for on the setup page. Tried once in the background: setup never
    // waits for rexo.email, and a failure only reaches the event log.
    if (dto.releaseNews === true) {
      void this.news.signup(email).catch((err) => log('warn', 'The release news sign-up failed.', { err }));
    }
    return {
      result: {
        admin: toAdminProfile(created.admin),
        roles: created.admin.roles.map(toRoleDto),
        organization: {
          id: created.organization.id,
          name: created.organization.name,
          slug: created.organization.slug,
        },
      },
      session,
    };
  }
}

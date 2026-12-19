import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { SsoProvider } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { type MeDto, toAdminProfile, toRoleDto } from '../../auth/auth.dto';
import type { LoginContext } from '../../auth/auth.service';
import { LINKED_MAILBOX_STATUS, mailboxCanSignIn } from '../../auth/mailbox-sign-in';
import { PasswordsService } from '../../auth/passwords.service';
import { type NewSession, SessionsService } from '../../auth/sessions.service';
import { ApiError } from '../../common/errors';
import { EventsService } from '../../events/events.service';
import { PrismaService } from '../../infra/prisma.service';
import { CAMPAIGN_ACCESS_OFF_MESSAGE, CampaignsSwitch } from '../../campaigns-switch/campaigns-switch.service';

/** A sign-in failure the sign-in page can explain. `code` goes into `?sso_error=`. */
export class SsoError extends ApiError {
  constructor(code: string, message: string, status = 401) {
    super(status, code, message);
  }
}

export interface SsoIdentity {
  email: string;
  name: string;
  /** Organisations to make the person an administrator of, if a new account is created. */
  provisionOrganizationIds: string[];
}

/**
 * The common end of every single sign-on: find the administrator by email
 * address (or create one when the provider allows it), and start a session.
 */
@Injectable()
export class SsoSignInService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordsService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly campaigns: CampaignsSwitch,
  ) {}

  async complete(provider: SsoProvider, identity: SsoIdentity, ctx: LoginContext): Promise<{ me: MeDto; session: NewSession }> {
    const email = identity.email.trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[^\s@]{1,253}$/.test(email)) {
      throw new SsoError('sso_failed', 'The sign-in provider did not give a usable email address.');
    }
    let admin = await this.prisma.admin.findUnique({ where: { email }, include: { roles: true } });
    if (!admin) {
      const orgs = provider.autoProvision ? identity.provisionOrganizationIds : [];
      if (orgs.length === 0) {
        await this.audit.recordQuietly(
          { action: 'auth.login_failed', actorLabel: email, target: email, details: { reason: 'sso_no_account', provider: provider.name } },
          ctx,
        );
        throw new SsoError('sso_no_account', 'There is no administrator with this email address. Ask the server owner to add you.', 403);
      }
      admin = await this.provision(provider, email, identity.name, orgs, ctx);
    }
    if (admin.disabled) {
      await this.audit.recordQuietly(
        { action: 'auth.login_failed', actorLabel: email, targetType: 'admin', targetId: admin.id, target: email, details: { reason: 'disabled', provider: provider.name } },
        ctx,
      );
      throw new SsoError('sso_disabled_account', 'This account has been turned off. Ask the server owner to turn it back on.', 403);
    }
    // An account linked to a mailbox only while that mailbox could sign in (see SessionsService.resolve).
    if (admin.mailboxId !== null) {
      const mailbox = await this.prisma.mailbox.findUnique({ where: { id: admin.mailboxId }, select: LINKED_MAILBOX_STATUS });
      if (!mailboxCanSignIn(mailbox)) {
        throw new SsoError('sso_disabled_account', 'Your mailbox cannot sign in at the moment, so the admin panel is closed to it too. Ask your administrator.', 403);
      }
    }
    if (!(await this.campaigns.allowsSignIn(admin.roles))) throw new SsoError('campaigns_off', CAMPAIGN_ACCESS_OFF_MESSAGE, 403);
    const session = await this.sessions.create(admin.id, ctx.ip, ctx.userAgent);
    const updated = await this.prisma.admin.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
    await this.audit.record(
      {
        action: 'auth.login',
        actorLabel: admin.email,
        actorId: admin.id,
        targetType: 'admin',
        targetId: admin.id,
        target: admin.email,
        details: { method: provider.kind, provider: provider.name },
      },
      ctx,
    );
    return { me: { admin: toAdminProfile(updated), roles: admin.roles.map(toRoleDto) }, session };
  }

  private async provision(provider: SsoProvider, email: string, name: string, organizationIds: string[], ctx: LoginContext) {
    const existingOrgs = await this.prisma.organization.findMany({ where: { id: { in: organizationIds } }, select: { id: true } });
    if (existingOrgs.length === 0) {
      throw new SsoError('sso_no_account', 'There is no administrator with this email address. Ask the server owner to add you.', 403);
    }
    // The account can only be used through single sign-on until someone
    // sets a password for it: nobody knows this one.
    const passwordHash = await this.passwords.hashAdminPassword(randomBytes(32).toString('base64url'));
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.admin.create({
        data: {
          email,
          name: (name || email.split('@')[0] || email).slice(0, 100),
          passwordHash,
          roles: { create: existingOrgs.map((o) => ({ role: 'org_admin' as const, organizationId: o.id })) },
        },
        include: { roles: true },
      });
      await this.audit.record(
        {
          action: 'admin.create',
          actorLabel: `single sign-on (${provider.name})`,
          targetType: 'admin',
          targetId: created.id,
          target: email,
          organizationId: existingOrgs[0]?.id ?? null,
          details: { via: provider.kind, roles: ['org_admin'] },
        },
        ctx,
        tx,
      );
      await this.events.emit('admin.created', { adminId: created.id, email, via: provider.kind }, { organizationId: existingOrgs[0]?.id ?? null }, tx);
      return created;
    });
  }
}

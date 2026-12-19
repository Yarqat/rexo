import { Injectable } from '@nestjs/common';
import { type Admin, type AdminRole, type Organization, Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { PasswordsService } from '../auth/passwords.service';
import { SessionsService } from '../auth/sessions.service';
import { resolveOrganization } from '../campaigns/scope';
import { conflict, forbidden, notFound, validationFailed } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type {
  CampaignAccessQueryDto,
  CampaignPersonDto,
  CampaignPersonListDto,
  GrantCampaignAccessDto,
  RevokeCampaignAccessQueryDto,
  RevokedCampaignAccessDto,
} from './campaign-access.dto';

/**
 * Stored as the password hash of an account that signs in with its mailbox.
 * It is never checked (see PasswordsService.verifyAccountPassword) and no
 * password can match it.
 */
const MAILBOX_SIGN_IN_MARKER = '!mailbox-sign-in';

// Matches no organisation.
const NOTHING = ['00000000-0000-0000-0000-000000000000'];

type RoleRow = AdminRole & { admin: Admin & { roles: AdminRole[] }; organization: Organization | null };

function toPerson(row: RoleRow): CampaignPersonDto {
  return {
    adminId: row.admin.id,
    name: row.admin.name,
    email: row.admin.email,
    signIn: row.admin.mailboxId ? 'mailbox' : 'separate',
    organizationId: row.organizationId as string,
    organizationName: row.organization?.name ?? '',
    grantedAt: row.createdAt,
    lastLoginAt: row.admin.lastLoginAt,
    disabled: row.admin.disabled,
    mfaEnabled: row.admin.totpEnabledAt !== null,
    otherAccess: row.admin.roles.some((r) => r.role !== 'campaign_manager'),
  };
}

/**
 * Who may use campaigns without being an administrator: campaign_manager
 * roles, given and taken away by the server owner and organisation
 * administrators, each in their own organisations.
 */
@Injectable()
export class CampaignAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordsService,
    private readonly sessions: SessionsService,
    private readonly events: EventsService,
  ) {}

  /** Organisations whose campaign access the caller manages. */
  private orgFilter(actor: Actor, organizationId?: string): Prisma.StringNullableFilter | string {
    if (actor.isOwner) return organizationId ?? { not: null };
    if (organizationId) return actor.orgIds.includes(organizationId) ? organizationId : { in: NOTHING };
    return { in: actor.orgIds.length ? actor.orgIds : NOTHING };
  }

  private readonly include = { admin: { include: { roles: true } }, organization: true } as const;

  async list(actor: Actor, query: CampaignAccessQueryDto): Promise<CampaignPersonListDto> {
    const p = paging(query);
    const where: Prisma.AdminRoleWhereInput = {
      role: 'campaign_manager',
      organizationId: this.orgFilter(actor, query.organizationId),
      ...(p.q
        ? { admin: { OR: [{ email: { contains: p.q.toLowerCase() } }, { name: { contains: p.q, mode: 'insensitive' } }] } }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.adminRole.findMany({
        where,
        include: this.include,
        orderBy: [{ admin: { name: 'asc' } }, { admin: { email: 'asc' } }],
        skip: p.skip,
        take: p.take,
      }),
      this.prisma.adminRole.count({ where }),
    ]);
    return pageOf(rows.map(toPerson), total, p);
  }

  async grant(actor: Actor, dto: GrantCampaignAccessDto, ctx: AuditContext): Promise<CampaignPersonDto> {
    if (dto.signIn === 'mailbox') return this.grantMailbox(actor, dto, ctx);
    return this.grantSeparate(actor, dto, ctx);
  }

  private async grantMailbox(actor: Actor, dto: GrantCampaignAccessDto, ctx: AuditContext): Promise<CampaignPersonDto> {
    if (!dto.mailboxId) throw validationFailed({ mailboxId: 'Choose the mailbox.' });
    const mailbox = await this.prisma.mailbox.findFirst({
      where: { id: dto.mailboxId, shared: false, domain: actor.domainManageWhere() },
      include: { domain: { select: { organizationId: true } } },
    });
    if (!mailbox) throw notFound('This mailbox');
    const organizationId = mailbox.domain.organizationId;
    if (dto.organizationId && dto.organizationId !== organizationId) {
      throw validationFailed({ mailboxId: 'Choose a mailbox in this organisation.' });
    }

    const existing = await this.prisma.admin.findUnique({ where: { email: mailbox.address }, include: { roles: true } });
    if (existing) return this.addToExisting(actor, existing, organizationId, 'mailbox', ctx);

    const created = await this.prisma
      .$transaction(async (tx) => {
        const admin = await tx.admin.create({
          data: {
            email: mailbox.address,
            name: mailbox.displayName.trim() || mailbox.localPart,
            passwordHash: MAILBOX_SIGN_IN_MARKER,
            mailboxId: mailbox.id,
            roles: { create: [{ role: 'campaign_manager', organizationId }] },
          },
        });
        await this.recordGrant(actor, admin, organizationId, 'mailbox', true, ctx, tx);
        return admin;
      })
      .catch((err: unknown) => {
        // Someone else gave the same mailbox access a moment ago.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw conflict('already_has_access', `${mailbox.address} already has campaign access.`);
        }
        throw err;
      });
    return this.person(created.id, organizationId);
  }

  private async grantSeparate(actor: Actor, dto: GrantCampaignAccessDto, ctx: AuditContext): Promise<CampaignPersonDto> {
    const email = (dto.email ?? '').trim().toLowerCase();
    const name = (dto.name ?? '').trim();
    if (!email) throw validationFailed({ email: 'Enter their email address.' });
    // Only an organisation the caller administers (never one they only have campaign access to).
    const organizationId = await resolveOrganization(this.prisma, actor, dto.organizationId, 'manage');

    const existing = await this.prisma.admin.findUnique({ where: { email }, include: { roles: true } });
    if (existing) return this.addToExisting(actor, existing, organizationId, 'separate', ctx);

    if (!name) throw validationFailed({ name: 'Enter their name.' });
    this.passwords.checkPolicy(dto.password ?? '', 'admin');
    const passwordHash = await this.passwords.hashAdminPassword(dto.password ?? '');
    const created = await this.prisma
      .$transaction(async (tx) => {
        const admin = await tx.admin.create({
          data: { email, name, passwordHash, roles: { create: [{ role: 'campaign_manager', organizationId }] } },
        });
        await this.recordGrant(actor, admin, organizationId, 'separate', true, ctx, tx);
        return admin;
      })
      .catch((err: unknown) => {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw conflict('email_taken', 'An account with this email address was just added. Try again.', { email: 'This email address is already in use.' });
        }
        throw err;
      });
    return this.person(created.id, organizationId);
  }

  /**
   * Campaign access for an account that already exists. Only one the caller
   * could manage on the Administrators page (the owner: any), so nobody can
   * reach into another organisation's accounts by guessing an address.
   */
  private async addToExisting(
    actor: Actor,
    existing: Admin & { roles: AdminRole[] },
    organizationId: string,
    via: 'mailbox' | 'separate',
    ctx: AuditContext,
  ): Promise<CampaignPersonDto> {
    if (existing.id === actor.adminId) {
      throw forbidden('You cannot change your own access. Ask another administrator.', 'cannot_change_self');
    }
    const label = existing.name || existing.email;
    if (existing.roles.some((r) => r.role === 'owner' || (r.role === 'org_admin' && r.organizationId === organizationId))) {
      throw conflict('already_has_access', `${label} is an administrator here and can already use campaigns.`);
    }
    if (existing.roles.some((r) => r.role === 'campaign_manager' && r.organizationId === organizationId)) {
      throw conflict('already_has_access', `${label} already has campaign access.`);
    }
    const manageable = actor.isOwner || existing.roles.every((r) => r.organizationId !== null && actor.orgIds.includes(r.organizationId));
    if (!manageable) {
      throw conflict(
        'email_taken',
        'An account with this email address already exists and also works for another organisation. Ask the server owner to give it campaign access.',
        { email: 'This email address is already in use.' },
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.adminRole.create({ data: { adminId: existing.id, role: 'campaign_manager', organizationId } });
      await this.recordGrant(actor, existing, organizationId, via, false, ctx, tx);
    });
    return this.person(existing.id, organizationId);
  }

  private async recordGrant(
    actor: Actor,
    admin: Admin,
    organizationId: string,
    via: 'mailbox' | 'separate',
    newAccount: boolean,
    ctx: AuditContext,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    await this.audit.record(
      {
        action: 'campaigns.access.grant',
        actor,
        targetType: 'admin',
        targetId: admin.id,
        target: admin.email,
        organizationId,
        details: { signIn: admin.mailboxId ? 'mailbox' : 'separate', requested: via, newAccount },
      },
      ctx,
      tx,
    );
    if (newAccount) {
      await this.events.emit(
        'admin.created',
        { adminId: admin.id, email: admin.email, roles: ['campaign_manager'] },
        { organizationId },
        tx,
      );
    }
  }

  private async person(adminId: string, organizationId: string): Promise<CampaignPersonDto> {
    const row = await this.prisma.adminRole.findFirst({
      where: { adminId, role: 'campaign_manager', organizationId },
      include: this.include,
    });
    if (!row) throw notFound('This person');
    return toPerson(row);
  }

  /**
   * Takes campaign access away in the caller's organisations (or one of
   * them). Their sessions end at once. An account left with no access is
   * deleted when it signs in with a mailbox, or when asked for a separate
   * sign-in; otherwise it stays, signed out, with no roles.
   */
  async revoke(actor: Actor, adminId: string, query: RevokeCampaignAccessQueryDto, ctx: AuditContext): Promise<RevokedCampaignAccessDto> {
    if (adminId === actor.adminId) {
      throw forbidden('You cannot change your own access. Ask another administrator.', 'cannot_change_self');
    }
    const admin = await this.prisma.admin.findUnique({ where: { id: adminId }, include: { roles: true } });
    const filter = this.orgFilter(actor, query.organizationId);
    const removing = await this.prisma.adminRole.findMany({
      where: { adminId, role: 'campaign_manager', organizationId: filter },
    });
    if (!admin || removing.length === 0) throw notFound('This person');

    const removedIds = new Set(removing.map((r) => r.id));
    const remaining = admin.roles.filter((r) => !removedIds.has(r.id));
    const orgIds = [...new Set(removing.map((r) => r.organizationId as string))];
    const deleteAccount = remaining.length === 0 && (admin.mailboxId !== null || query.deleteAccount === 'true');

    await this.prisma.$transaction(async (tx) => {
      if (deleteAccount) {
        // Roles, sessions and API tokens go with the account (ON DELETE CASCADE).
        await tx.admin.delete({ where: { id: admin.id } });
      } else {
        await tx.adminRole.deleteMany({ where: { id: { in: [...removedIds] } } });
        if (remaining.length === 0) await tx.apiToken.deleteMany({ where: { adminId: admin.id } });
      }
      await this.audit.record(
        {
          action: 'campaigns.access.revoke',
          actor,
          targetType: 'admin',
          targetId: admin.id,
          target: admin.email,
          organizationId: orgIds.length === 1 ? orgIds[0] : null,
          details: { organizations: orgIds, signIn: admin.mailboxId ? 'mailbox' : 'separate', accountDeleted: deleteAccount, signedOut: true },
        },
        ctx,
        tx,
      );
    });
    // Like any change of roles: whatever was open on the old terms ends now.
    if (!deleteAccount) await this.sessions.revokeAllForAdmin(admin.id);
    return { ok: true, accountDeleted: deleteAccount };
  }
}

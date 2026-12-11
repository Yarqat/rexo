import { Injectable } from '@nestjs/common';
import { type Admin, type AdminRole, type AdminRoleKind, Prisma } from '@prisma/client';
import { ApiTokensService } from '../api-tokens/api-tokens.service';
import type { ApiTokenListDto } from '../api-tokens/api-tokens.dto';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { toAdminProfile, toRoleDto } from '../auth/auth.dto';
import { PasswordsService } from '../auth/passwords.service';
import { SessionsService } from '../auth/sessions.service';
import { conflict, forbidden, notFound, validationFailed } from '../common/errors';
import { EventsService } from '../events/events.service';
import { type ListQueryDto, pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import type { AdminDto, AdminListDto, CreateAdminDto, RoleInputDto, UpdateAdminDto } from './admins.dto';

type AdminRow = Admin & { roles: AdminRole[] };

interface ResolvedRole {
  role: AdminRoleKind;
  organizationId: string | null;
  domainId: string | null;
}

function toDto(row: AdminRow): AdminDto {
  return { ...toAdminProfile(row), roles: row.roles.map(toRoleDto) };
}

@Injectable()
export class AdminsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordsService,
    private readonly sessions: SessionsService,
    private readonly tokens: ApiTokensService,
    private readonly events: EventsService,
  ) {}

  /**
   * Administrators the caller may see and manage. An organisation's admin
   * sees only accounts whose every role sits inside their organisations, so
   * an account that also works for another tenant (or is an owner) stays
   * out of reach. The caller always sees themselves.
   */
  private scope(actor: Actor): Prisma.AdminWhereInput {
    if (actor.isOwner) return {};
    return {
      OR: [
        { id: actor.adminId },
        {
          roles: {
            some: {},
            every: { role: { not: 'owner' }, organizationId: { in: actor.orgIds } },
          },
        },
      ],
    };
  }

  async list(actor: Actor, query: ListQueryDto): Promise<AdminListDto> {
    const p = paging(query);
    const where: Prisma.AdminWhereInput = {
      AND: [
        this.scope(actor),
        p.q
          ? { OR: [{ email: { contains: p.q.toLowerCase() } }, { name: { contains: p.q, mode: 'insensitive' } }] }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.admin.findMany({ where, include: { roles: true }, orderBy: { email: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.admin.count({ where }),
    ]);
    return pageOf(rows.map(toDto), total, p);
  }

  private async find(actor: Actor, id: string): Promise<AdminRow> {
    const row = await this.prisma.admin.findFirst({
      where: { AND: [this.scope(actor), { id }] },
      include: { roles: true },
    });
    if (!row) throw notFound('This administrator');
    return row;
  }

  /** Another administrator's API tokens, for an owner or that administrator's organisation administrator. */
  async listTokens(actor: Actor, id: string, query: ListQueryDto): Promise<ApiTokenListDto> {
    const admin = await this.find(actor, id);
    return this.tokens.listFor(admin.id, query);
  }

  /** Revokes one of an administrator's API tokens; same visibility rules as everything else here. */
  async removeToken(actor: Actor, id: string, tokenId: string, ctx: AuditContext): Promise<void> {
    const admin = await this.find(actor, id);
    await this.tokens.removeFor(actor, { id: admin.id, email: admin.email, organizationId: this.organizationOf(admin.roles) }, tokenId, ctx);
  }

  /** Checks each requested role is one the caller may hand out, and fills in the organisation of a domain role. */
  private async resolveRoles(actor: Actor, inputs: RoleInputDto[]): Promise<ResolvedRole[]> {
    const resolved: ResolvedRole[] = [];
    for (const input of inputs) {
      if (input.role === 'owner') {
        if (!actor.isOwner) throw forbidden('Only a server owner can make someone else an owner.');
        resolved.push({ role: 'owner', organizationId: null, domainId: null });
      } else if (input.role === 'org_admin') {
        if (!input.organizationId) {
          throw validationFailed({ roles: 'Choose the organisation this administrator looks after.' });
        }
        const org = await this.prisma.organization.findFirst({
          where: { AND: [actor.orgWhere(), { id: input.organizationId }] },
          select: { id: true },
        });
        if (!org) throw notFound('This organisation');
        resolved.push({ role: 'org_admin', organizationId: org.id, domainId: null });
      } else {
        if (!input.domainId) {
          throw validationFailed({ roles: 'Choose the domain this administrator looks after.' });
        }
        const domain = await this.prisma.domain.findFirst({
          where: { AND: [actor.domainManageWhere(), { id: input.domainId }] },
          select: { id: true, organizationId: true },
        });
        if (!domain) throw notFound('This domain');
        resolved.push({ role: 'domain_admin', organizationId: domain.organizationId, domainId: domain.id });
      }
    }
    // The same grant twice adds nothing; keep one.
    const unique = new Map<string, ResolvedRole>();
    for (const r of resolved) unique.set(`${r.role}:${r.organizationId ?? ''}:${r.domainId ?? ''}`, r);
    return [...unique.values()];
  }

  private organizationOf(roles: ResolvedRole[] | AdminRole[]): string | null {
    const ids = new Set(roles.map((r) => r.organizationId).filter((id): id is string => Boolean(id)));
    return ids.size === 1 ? ([...ids][0] ?? null) : null;
  }

  async create(actor: Actor, dto: CreateAdminDto, ctx: AuditContext): Promise<AdminDto> {
    const email = dto.email.trim().toLowerCase();
    const name = dto.name.trim();
    if (!name) throw validationFailed({ name: 'Enter a name.' });
    this.passwords.checkPolicy(dto.password, 'admin');
    const roles = await this.resolveRoles(actor, dto.roles);

    if ((await this.prisma.admin.count({ where: { email } })) > 0) {
      throw conflict('email_taken', 'An administrator with this email address already exists.', {
        email: 'This email address is already in use.',
      });
    }
    const passwordHash = await this.passwords.hashAdminPassword(dto.password);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.admin.create({
        data: { email, name, passwordHash, roles: { create: roles } },
        include: { roles: true },
      });
      await this.audit.record(
        {
          action: 'admin.create',
          actor,
          targetType: 'admin',
          targetId: created.id,
          target: created.email,
          organizationId: this.organizationOf(roles),
          details: { roles: roles.map((r) => r.role) },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        'admin.created',
        { adminId: created.id, email: created.email, roles: roles.map((r) => r.role) },
        { organizationId: this.organizationOf(roles) },
        tx,
      );
      return created;
    });
    return toDto(row);
  }

  private async activeOwnerCount(excludingAdminId: string): Promise<number> {
    return this.prisma.admin.count({
      where: { id: { not: excludingAdminId }, disabled: false, roles: { some: { role: 'owner' } } },
    });
  }

  async update(actor: Actor, id: string, dto: UpdateAdminDto, ctx: AuditContext): Promise<AdminDto> {
    const existing = await this.find(actor, id);
    const isSelf = existing.id === actor.adminId;
    const wasOwner = existing.roles.some((r) => r.role === 'owner');
    const data: Prisma.AdminUpdateInput = {};
    const changed: string[] = [];

    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw validationFailed({ name: 'Enter a name.' });
      data.name = name;
      changed.push('name');
    }

    let previousEmail: string | null = null;
    if (dto.email !== undefined) {
      const email = dto.email.trim().toLowerCase();
      if (email !== existing.email) {
        if (!isSelf && !actor.isOwner) {
          throw forbidden("Only a server owner can change another administrator's email address.");
        }
        if (isSelf) {
          // The address is how the account signs in and is recovered; the
          // same rule as for a new password applies.
          const ok = await this.passwords.verifyAdminPassword(existing.passwordHash, dto.currentPassword ?? '');
          if (!ok) throw validationFailed({ currentPassword: 'Enter your current password to change your email address.' });
        }
        if ((await this.prisma.admin.count({ where: { email, id: { not: existing.id } } })) > 0) {
          throw conflict('email_taken', 'An administrator with this email address already exists.', {
            email: 'This email address is already in use.',
          });
        }
        data.email = email;
        previousEmail = existing.email;
        changed.push('email');
      }
    }

    if (dto.password !== undefined) {
      if (isSelf) {
        // Someone who walks up to an unlocked browser must not be able to
        // take the account over by setting a new password.
        const ok = await this.passwords.verifyAdminPassword(existing.passwordHash, dto.currentPassword ?? '');
        if (!ok) throw validationFailed({ currentPassword: 'Enter your current password to choose a new one.' });
      }
      this.passwords.checkPolicy(dto.password, 'admin');
      data.passwordHash = await this.passwords.hashAdminPassword(dto.password);
      changed.push('password');
    }

    if (dto.disabled !== undefined && dto.disabled !== existing.disabled) {
      if (isSelf) throw forbidden('You cannot turn off your own account.', 'cannot_change_self');
      data.disabled = dto.disabled;
      changed.push('disabled');
    }

    let roles: ResolvedRole[] | undefined;
    if (dto.roles !== undefined) {
      if (isSelf) throw forbidden('You cannot change your own roles. Ask another administrator.', 'cannot_change_self');
      roles = await this.resolveRoles(actor, dto.roles);
      changed.push('roles');
    }

    if (dto.resetMfa === true) {
      if (isSelf) throw forbidden('Use the security page to turn off your own two-step sign-in.', 'cannot_change_self');
      data.totpSecretEnc = null;
      data.totpPendingSecretEnc = null;
      data.totpEnabledAt = null;
      data.recoveryCodeHashes = [];
      changed.push('mfa');
    }

    const losesOwner = wasOwner && ((roles && !roles.some((r) => r.role === 'owner')) || data.disabled === true);
    if (losesOwner && (await this.activeOwnerCount(existing.id)) === 0) {
      throw conflict('last_owner', 'This is the only active owner. Make someone else an owner first.');
    }

    // A new password, a disabled account, changed roles or removed two-step
    // sign-in all end the account's sessions, so nothing keeps running on
    // the old terms. When someone else makes the change, the account's API
    // tokens go too: they may have been made by whoever the change is meant
    // to shut out. The caller's own current session and tokens survive their
    // own password change.
    // Someone else changing the sign-in address is treated like a password
    // reset: whoever held the account under the old address is shut out.
    const revokesAccess =
      changed.some((c) => ['password', 'disabled', 'roles', 'mfa'].includes(c)) || (changed.includes('email') && !isSelf);
    const revokesTokens = revokesAccess && !isSelf;

    const row = await this.prisma.$transaction(async (tx) => {
      if (roles) {
        await tx.adminRole.deleteMany({ where: { adminId: existing.id } });
        await tx.adminRole.createMany({ data: roles.map((r) => ({ ...r, adminId: existing.id })) });
      }
      const revokedTokens = revokesTokens ? (await tx.apiToken.deleteMany({ where: { adminId: existing.id } })).count : 0;
      // identity: resetting two-step sign-in removes the account's passkeys too.
      if (changed.includes('mfa')) await tx.webauthnCredential.deleteMany({ where: { adminId: existing.id } });
      const updated = await tx.admin.update({ where: { id: existing.id }, data, include: { roles: true } }).catch((err: unknown) => {
        // Another request took the address between the check above and now.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw conflict('email_taken', 'An administrator with this email address already exists.', {
            email: 'This email address is already in use.',
          });
        }
        throw err;
      });
      await this.audit.record(
        {
          action: changed.includes('roles') ? 'admin.roles_change' : 'admin.update',
          actor,
          targetType: 'admin',
          targetId: updated.id,
          target: updated.email,
          organizationId: this.organizationOf(updated.roles),
          details: {
            changed,
            ...(roles ? { roles: roles.map((r) => r.role) } : {}),
            ...(previousEmail ? { previousEmail } : {}),
            ...(revokesAccess ? { signedOut: true } : {}),
            ...(revokesTokens ? { apiAccessRevoked: revokedTokens } : {}),
          },
        },
        ctx,
        tx,
      );
      return updated;
    });

    if (revokesAccess) {
      await this.sessions.revokeAllForAdmin(existing.id, isSelf ? actor.sessionId : null);
    }
    return toDto(row);
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    const existing = await this.find(actor, id);
    if (existing.id === actor.adminId) {
      throw forbidden('You cannot delete your own account. Ask another administrator.', 'cannot_change_self');
    }
    if (existing.roles.some((r) => r.role === 'owner') && (await this.activeOwnerCount(existing.id)) === 0) {
      throw conflict('last_owner', 'This is the only active owner. Make someone else an owner first.');
    }
    await this.prisma.$transaction(async (tx) => {
      // Sessions, roles and API tokens go with the account (ON DELETE CASCADE).
      await tx.admin.delete({ where: { id: existing.id } });
      await this.audit.record(
        { action: 'admin.delete', actor, targetType: 'admin', targetId: existing.id, target: existing.email, organizationId: this.organizationOf(existing.roles) },
        ctx,
        tx,
      );
    });
  }
}

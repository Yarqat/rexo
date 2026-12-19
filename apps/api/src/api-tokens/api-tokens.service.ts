import { Injectable } from '@nestjs/common';
import type { ApiToken, Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import { API_TOKEN_PREFIX } from '../auth/access.guard';
import type { Actor } from '../auth/actor';
import { PasswordsService } from '../auth/passwords.service';
import { randomToken, sha256 } from '../common/crypto';
import { conflict, notFound, validationFailed } from '../common/errors';
import { type ListQueryDto, pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import type { ApiTokenDto, ApiTokenListDto, CreateApiTokenDto, CreatedApiTokenDto } from './api-tokens.dto';

const MAX_TOKENS_PER_ADMIN = 50;

/** The stored hash never leaves the API. */
function toDto(row: ApiToken): ApiTokenDto {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
  };
}

/**
 * API tokens belong to one administrator and act with that administrator's
 * roles. These routes manage the caller's own tokens: the scope here is the
 * caller's admin id, on every query. Owners and organisation administrators
 * see and revoke other people's tokens through AdminsService, which checks
 * they may manage that administrator first.
 */
@Injectable()
export class ApiTokensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly passwords: PasswordsService,
  ) {}

  async list(actor: Actor, query: ListQueryDto): Promise<ApiTokenListDto> {
    return this.listFor(actor.adminId, query);
  }

  /** One administrator's tokens. The caller must already have checked it may see them. */
  async listFor(adminId: string, query: ListQueryDto): Promise<ApiTokenListDto> {
    const p = paging(query);
    const where: Prisma.ApiTokenWhereInput = {
      adminId,
      ...(p.q ? { name: { contains: p.q, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.apiToken.findMany({ where, orderBy: { createdAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.apiToken.count({ where }),
    ]);
    return pageOf(rows.map(toDto), total, p);
  }

  async create(actor: Actor, dto: CreateApiTokenDto, ctx: AuditContext): Promise<CreatedApiTokenDto> {
    const name = dto.name.trim();
    if (!name) throw validationFailed({ name: 'Enter a name for the token.' });
    // A token outlives the session and acts with every role the account has,
    // so whoever makes one must show they know the password, not just hold a cookie.
    const admin = await this.prisma.admin.findUnique({ where: { id: actor.adminId }, select: { passwordHash: true } });
    if (!admin || !(await this.passwords.verifyAdminPassword(admin.passwordHash, dto.currentPassword))) {
      throw validationFailed(
        { currentPassword: 'Enter your current password to create a token.' },
        'The token was not created: the current password is not correct.',
      );
    }
    let expiresAt: Date | null = null;
    if (dto.expiresAt) {
      expiresAt = new Date(dto.expiresAt);
      if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        throw validationFailed({ expiresAt: 'Choose a date in the future.' });
      }
    }
    if ((await this.prisma.apiToken.count({ where: { adminId: actor.adminId } })) >= MAX_TOKENS_PER_ADMIN) {
      throw conflict('too_many_tokens', `You already have ${MAX_TOKENS_PER_ADMIN} API tokens. Delete one you no longer use first.`);
    }

    // 32 random bytes: far too much entropy to guess, so a plain SHA-256 is
    // the right hash here (a slow password hash would only slow every request).
    const token = `${API_TOKEN_PREFIX}${randomToken(32)}`;
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.apiToken.create({
        data: { adminId: actor.adminId, name, prefix: token.slice(0, API_TOKEN_PREFIX.length + 6), tokenHash: sha256(token), expiresAt },
      });
      await this.audit.record(
        { action: 'api_token.create', actor, targetType: 'api_token', targetId: created.id, target: created.name },
        ctx,
        tx,
      );
      return created;
    });
    return { ...toDto(row), token };
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    await this.removeFor(actor, { id: actor.adminId, email: actor.email, organizationId: null }, id, ctx);
  }

  /**
   * Deletes one of an administrator's tokens. The caller must already have
   * checked it may manage `owner`; the token must belong to them.
   */
  async removeFor(
    actor: Actor,
    owner: { id: string; email: string; organizationId: string | null },
    id: string,
    ctx: AuditContext,
  ): Promise<void> {
    const existing = await this.prisma.apiToken.findFirst({ where: { id, adminId: owner.id } });
    if (!existing) throw notFound('This API token');
    const someoneElse = owner.id !== actor.adminId;
    await this.prisma.$transaction(async (tx) => {
      await tx.apiToken.delete({ where: { id: existing.id } });
      await this.audit.record(
        {
          action: 'api_token.delete',
          actor,
          targetType: 'api_token',
          targetId: existing.id,
          target: existing.name,
          organizationId: owner.organizationId,
          ...(someoneElse ? { details: { adminId: owner.id, admin: owner.email } } : {}),
        },
        ctx,
        tx,
      );
    });
  }
}

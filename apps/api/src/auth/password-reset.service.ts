import { Injectable } from '@nestjs/common';
import type { Admin, AdminPasswordReset, AdminRole } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import { sha256 } from '../common/crypto';
import { ApiError } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import type { PasswordResetDoneDto, PasswordResetInfoDto } from './auth.dto';
import { PasswordsService } from './passwords.service';

/**
 * The link an owner passes on. The token sits after `#`, so it is never sent
 * to the server in a request line and never lands in a proxy's access log
 * or a Referer header; the page reads it and posts it.
 */
export function passwordResetUrl(hostname: string, token: string): string {
  return `https://${hostname}/admin/reset-password#${token}`;
}

/** One answer for a link that never existed, expired or was used, so none can be told apart. */
export const resetLinkInvalid = (): ApiError =>
  new ApiError(
    410,
    'reset_link_invalid',
    'This password reset link has expired or was already used. Ask your server owner for a new one.',
  );

/**
 * Uses the one-time links made under Access, Administrators. Making them is
 * in AdminsService, which checks who may help whom.
 */
@Injectable()
export class PasswordResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordsService,
    private readonly audit: AuditService,
  ) {}

  /** The link and its account while the link can still be used; otherwise the same error every time. */
  private async live(token: string): Promise<{ link: AdminPasswordReset; admin: Admin & { roles: AdminRole[] } }> {
    const link = await this.prisma.adminPasswordReset.findUnique({ where: { tokenHash: sha256(token) } });
    if (!link || link.usedAt !== null || link.expiresAt.getTime() <= Date.now()) throw resetLinkInvalid();
    const admin = await this.prisma.admin.findUnique({ where: { id: link.adminId }, include: { roles: true } });
    // Turned off, or switched to mailbox sign-in, after the link was made.
    if (!admin || admin.disabled || admin.mailboxId !== null) throw resetLinkInvalid();
    return { link, admin };
  }

  /** Who the link is for, so the page can say so before a password is typed. */
  async check(token: string): Promise<PasswordResetInfoDto> {
    const { link, admin } = await this.live(token);
    return { email: admin.email, name: admin.name, expiresAt: link.expiresAt };
  }

  /**
   * Sets the new password and uses up the link, in one transaction: two
   * requests with the same link cannot both succeed. Every session of the
   * account ends, and any other unused link for it stops working.
   */
  async reset(token: string, password: string, ctx: AuditContext): Promise<PasswordResetDoneDto> {
    const { admin } = await this.live(token);
    // A password that breaks the rules does not use up the link.
    this.passwords.checkPolicy(password, 'admin');
    const passwordHash = await this.passwords.hashAdminPassword(password);
    const now = new Date();
    // Shown in an organisation's own audit log when the account belongs to exactly one.
    const orgIds = new Set(admin.roles.map((r) => r.organizationId).filter((id): id is string => Boolean(id)));

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.adminPasswordReset.updateMany({
        where: { tokenHash: sha256(token), usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw resetLinkInvalid();
      await tx.admin.update({ where: { id: admin.id }, data: { passwordHash } });
      const sessions = await tx.session.deleteMany({ where: { adminId: admin.id } });
      await tx.adminPasswordReset.deleteMany({ where: { adminId: admin.id, usedAt: null } });
      await this.audit.record(
        {
          action: 'admin.password_reset',
          actorLabel: admin.email,
          actorId: admin.id,
          targetType: 'admin',
          targetId: admin.id,
          target: admin.email,
          organizationId: orgIds.size === 1 ? [...orgIds][0] : null,
          details: { via: 'reset_link', signedOut: sessions.count },
        },
        ctx,
        tx,
      );
    });
    return { email: admin.email };
  }
}

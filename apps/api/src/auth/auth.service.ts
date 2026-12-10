import { Injectable } from '@nestjs/common';
import { AuditService, type AuditContext } from '../audit/audit.service';
import { ApiError, conflict, forbidden, notFound, validationFailed } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import { Actor } from './actor';
import {
  type LoginDto,
  type MeDto,
  type MfaConfirmedDto,
  type MfaEnrollDto,
  toAdminProfile,
  toRoleDto,
} from './auth.dto';
import { LoginThrottleService } from './login-throttle.service';
import { PasswordsService } from './passwords.service';
import { type NewSession, SessionsService } from './sessions.service';
import { TotpService } from './totp.service';

export interface LoginContext extends AuditContext {
  ip: string;
  userAgent: string | null;
}

const invalidCredentials = (): ApiError =>
  new ApiError(401, 'invalid_credentials', 'The email address or password is not correct.');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordsService,
    private readonly sessions: SessionsService,
    private readonly throttle: LoginThrottleService,
    private readonly totp: TotpService,
    private readonly audit: AuditService,
  ) {}

  async login(dto: LoginDto, ctx: LoginContext): Promise<{ me: MeDto; session: NewSession }> {
    const email = dto.email.trim().toLowerCase();
    await this.throttle.assertNotLocked(email, ctx.ip);

    const admin = await this.prisma.admin.findUnique({ where: { email }, include: { roles: true } });
    const passwordOk = await this.passwords.verifyAdminPassword(admin?.passwordHash ?? null, dto.password);

    if (!admin || !passwordOk) {
      await this.failed(email, ctx, 'bad_password');
      throw invalidCredentials();
    }
    if (admin.disabled) {
      await this.audit.recordQuietly(
        { action: 'auth.login_failed', actorLabel: email, targetType: 'admin', targetId: admin.id, target: email, details: { reason: 'disabled' } },
        ctx,
      );
      throw forbidden('This account has been turned off. Ask the server owner to turn it back on.', 'account_disabled');
    }

    if (admin.totpEnabledAt && admin.totpSecretEnc) {
      const code = dto.totp?.trim();
      if (!code) {
        // Not a failure: the password was right, the panel now asks for the code.
        throw new ApiError(401, 'mfa_required', 'Enter the code from your authenticator app.', undefined, {
          mfaRequired: true,
        });
      }
      const ok = await this.checkSecondFactor(admin.id, admin.totpSecretEnc, admin.recoveryCodeHashes, code);
      if (!ok) {
        await this.failed(email, ctx, 'bad_mfa_code');
        throw new ApiError(
          401,
          'invalid_mfa_code',
          'That code is not correct or has expired. Enter the current code from your authenticator app.',
          { totp: 'This code is not correct.' },
          { mfaRequired: true },
        );
      }
    }

    await this.throttle.recordSuccess(email, ctx.ip);
    const session = await this.sessions.create(admin.id, ctx.ip, ctx.userAgent);
    const updated = await this.prisma.admin.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
    await this.audit.record(
      { action: 'auth.login', actorLabel: email, actorId: admin.id, targetType: 'admin', targetId: admin.id, target: email },
      ctx,
    );
    return { me: { admin: toAdminProfile(updated), roles: admin.roles.map(toRoleDto) }, session };
  }

  private async failed(email: string, ctx: LoginContext, reason: string): Promise<void> {
    const locked = await this.throttle.recordFailure(email, ctx.ip);
    await this.audit.recordQuietly(
      { action: 'auth.login_failed', actorLabel: email.slice(0, 254), target: email.slice(0, 254), details: { reason, locked } },
      ctx,
    );
    if (locked) {
      await this.audit.recordQuietly(
        { action: 'auth.lockout', actorLabel: email.slice(0, 254), target: email.slice(0, 254) },
        ctx,
      );
    }
  }

  private async checkSecondFactor(
    adminId: string,
    sealedSecret: string,
    recoveryHashes: string[],
    code: string,
  ): Promise<boolean> {
    if (await this.totp.verify(adminId, sealedSecret, code)) return true;
    if (!this.totp.looksLikeRecoveryCode(code)) return false;
    const hash = this.totp.hashRecoveryCode(code);
    if (!recoveryHashes.includes(hash)) return false;
    // Remove the code in the same statement that checks it is still there,
    // so two requests racing with one code cannot both succeed.
    const removed = await this.prisma.$executeRaw`
      UPDATE "admins"
      SET "recovery_code_hashes" = array_remove("recovery_code_hashes", ${hash})
      WHERE "id" = ${adminId}::uuid AND ${hash} = ANY("recovery_code_hashes")`;
    return removed === 1;
  }

  async logout(actor: Actor, ctx: AuditContext): Promise<void> {
    if (actor.sessionId) await this.sessions.revoke(actor.sessionId);
    await this.audit.record(
      { action: 'auth.logout', actor, targetType: 'admin', targetId: actor.adminId, target: actor.email },
      ctx,
    );
  }

  async me(actor: Actor): Promise<MeDto> {
    const admin = await this.prisma.admin.findUnique({ where: { id: actor.adminId }, include: { roles: true } });
    if (!admin) throw notFound('Your account');
    return { admin: toAdminProfile(admin), roles: admin.roles.map(toRoleDto) };
  }

  async mfaEnroll(actor: Actor, ctx: AuditContext): Promise<MfaEnrollDto> {
    const admin = await this.prisma.admin.findUnique({ where: { id: actor.adminId } });
    if (!admin) throw notFound('Your account');
    if (admin.totpEnabledAt) {
      throw conflict('mfa_already_enabled', 'Two-step sign-in is already on. Remove it first to set it up again.');
    }
    const secret = this.totp.newSecret();
    await this.prisma.admin.update({
      where: { id: admin.id },
      data: { totpPendingSecretEnc: this.totp.seal(secret) },
    });
    await this.audit.record(
      { action: 'auth.mfa_enroll_started', actor, targetType: 'admin', targetId: admin.id, target: admin.email },
      ctx,
    );
    return { otpauthUrl: this.totp.otpauthUrl(admin.email, secret), secret };
  }

  async mfaConfirm(actor: Actor, code: string, ctx: AuditContext): Promise<MfaConfirmedDto> {
    const admin = await this.prisma.admin.findUnique({ where: { id: actor.adminId } });
    if (!admin) throw notFound('Your account');
    if (admin.totpEnabledAt) {
      throw conflict('mfa_already_enabled', 'Two-step sign-in is already on.');
    }
    if (!admin.totpPendingSecretEnc) {
      throw conflict('mfa_not_started', 'Start two-step sign-in setup first, then enter the code.');
    }
    if (!(await this.totp.verify(admin.id, admin.totpPendingSecretEnc, code))) {
      throw validationFailed(
        { code: 'This code is not correct. Enter the current code from your authenticator app.' },
        'That code is not correct or has expired.',
      );
    }
    const recovery = this.totp.newRecoveryCodes();
    await this.prisma.admin.update({
      where: { id: admin.id },
      data: {
        totpSecretEnc: admin.totpPendingSecretEnc,
        totpPendingSecretEnc: null,
        totpEnabledAt: new Date(),
        recoveryCodeHashes: recovery.hashes,
      },
    });
    // Any other browser signed in with only the password is signed out.
    await this.sessions.revokeAllForAdmin(admin.id, actor.sessionId);
    await this.audit.record(
      { action: 'auth.mfa_enabled', actor, targetType: 'admin', targetId: admin.id, target: admin.email },
      ctx,
    );
    return { mfaEnabled: true, recoveryCodes: recovery.codes };
  }

  async mfaRemove(actor: Actor, ctx: AuditContext): Promise<void> {
    await this.prisma.admin.update({
      where: { id: actor.adminId },
      data: { totpSecretEnc: null, totpPendingSecretEnc: null, totpEnabledAt: null, recoveryCodeHashes: [] },
    });
    await this.sessions.revokeAllForAdmin(actor.adminId, actor.sessionId);
    await this.audit.record(
      { action: 'auth.mfa_removed', actor, targetType: 'admin', targetId: actor.adminId, target: actor.email },
      ctx,
    );
  }
}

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
  type MfaRemoveDto,
  type RecoveryCodesDto,
  type RecoveryCodesRegenerateDto,
  toAdminProfile,
  toRoleDto,
} from './auth.dto';
import { LoginThrottleService } from './login-throttle.service';
import { LINKED_MAILBOX_SECRET, linkedMailboxAllows } from './mailbox-sign-in';
import { PasswordsService } from './passwords.service';
import { type NewSession, SessionsService } from './sessions.service';
import { TotpService } from './totp.service';
// identity: passkeys as a second step, and the "require single sign-on" switch.
import { invalidPasskey, WebauthnService } from '../identity/passkeys/webauthn.service';
import { SsoPolicyService } from '../identity/sso/sso-policy.service';
// Campaign access cannot sign in while marketing is off.
import { CampaignsSwitch } from '../campaigns-switch/campaigns-switch.service';

export interface LoginContext extends AuditContext {
  ip: string;
  userAgent: string | null;
}

const invalidCredentials = (): ApiError =>
  new ApiError(401, 'invalid_credentials', 'The email address or password is not correct.');

/** Said only after the right password, like a turned-off account. */
export const mailboxUnavailable = (): ApiError =>
  forbidden(
    'Your mailbox cannot sign in at the moment, so the admin panel is closed to it too. Ask your administrator.',
    'mailbox_unavailable',
  );

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordsService,
    private readonly sessions: SessionsService,
    private readonly throttle: LoginThrottleService,
    private readonly totp: TotpService,
    private readonly audit: AuditService,
    private readonly webauthn: WebauthnService,
    private readonly ssoPolicy: SsoPolicyService,
    private readonly campaigns: CampaignsSwitch,
  ) {}

  async login(dto: LoginDto, ctx: LoginContext): Promise<{ me: MeDto; session: NewSession }> {
    const email = dto.email.trim().toLowerCase();
    // Only locks on this client are checked up front. An account-wide lock
    // never refuses the right password and code (see LoginThrottleService).
    await this.throttle.assertNotLocked(email, ctx.ip);

    const admin = await this.prisma.admin.findUnique({
      where: { email },
      include: { roles: true, mailbox: { select: LINKED_MAILBOX_SECRET } },
    });
    // An account linked to a mailbox is checked against the mailbox's own
    // password; the work done is the same for every kind of account.
    const passwordOk = await this.passwords.verifyAccountPassword(admin, dto.password);

    // identity: while single sign-on is required, passwords work only for the
    // break-glass owners. Everyone else gets the same answer whether the
    // password was right or not, after the same amount of work.
    await this.ssoPolicy.assertLocalSignInAllowed(admin?.id ?? null);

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
    if (!linkedMailboxAllows(admin)) {
      await this.audit.recordQuietly(
        { action: 'auth.login_failed', actorLabel: email, targetType: 'admin', targetId: admin.id, target: email, details: { reason: 'mailbox_unavailable' } },
        ctx,
      );
      throw mailboxUnavailable();
    }
    if (!(await this.campaigns.allowsSignIn(admin.roles))) {
      await this.audit.recordQuietly(
        { action: 'auth.login_failed', actorLabel: email, targetType: 'admin', targetId: admin.id, target: email, details: { reason: 'campaigns_off' } },
        ctx,
      );
      await this.campaigns.assertSignInAllowed(admin.roles);
    }

    const totpOn = Boolean(admin.totpEnabledAt && admin.totpSecretEnc);
    const passkeys = await this.webauthn.count({ kind: 'admin', id: admin.id });
    if (totpOn || passkeys > 0) {
      const methods = [...(totpOn ? ['totp'] : []), ...(passkeys > 0 ? ['passkey'] : [])];
      // A fresh passkey challenge comes with every "second step needed" answer.
      const challenge = async (): Promise<Record<string, unknown>> => {
        const passkeyOptions = passkeys > 0 ? await this.webauthn.authenticationOptions({ kind: 'admin', id: admin.id }) : null;
        return { mfaRequired: true, mfaMethods: methods, ...(passkeyOptions ? { passkeyOptions } : {}) };
      };
      const code = dto.totp?.trim();
      if (dto.passkey !== undefined) {
        if (!(passkeys > 0 && (await this.webauthn.verifyForOwner({ kind: 'admin', id: admin.id }, dto.passkey)))) {
          await this.failed(email, ctx, 'bad_passkey');
          const err = invalidPasskey();
          throw new ApiError(401, err.code, err.message, undefined, await challenge());
        }
      } else if (code) {
        const ok = await this.checkSecondFactor(admin.id, totpOn ? admin.totpSecretEnc : null, admin.recoveryCodeHashes, code);
        if (!ok) {
          await this.failed(email, ctx, 'bad_mfa_code');
          throw new ApiError(
            401,
            'invalid_mfa_code',
            totpOn
              ? 'That code is not correct or has expired. Enter the current code from your authenticator app.'
              : 'That recovery code is not correct. Use your passkey, or another recovery code.',
            { totp: 'This code is not correct.' },
            await challenge(),
          );
        }
      } else {
        // Not a failure: the password was right, the panel now asks for the second step.
        throw new ApiError(
          401,
          'mfa_required',
          totpOn ? 'Enter the code from your authenticator app.' : 'Confirm with your passkey.',
          undefined,
          await challenge(),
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
    sealedSecret: string | null,
    recoveryHashes: string[],
    code: string,
  ): Promise<boolean> {
    if (sealedSecret && (await this.totp.verify(adminId, sealedSecret, code))) return true;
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
    // Names of the organisations the roles refer to, so an account that
    // cannot list organisations (campaign access only) can still show them.
    const orgIds = [...new Set(admin.roles.map((r) => r.organizationId).filter((id): id is string => id !== null))];
    const organizations = orgIds.length
      ? await this.prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
      : [];
    return { admin: toAdminProfile(admin), roles: admin.roles.map(toRoleDto), organizations, campaignsEnabled: await this.campaigns.enabled() };
  }

  /** The caller's account with what is needed to check their current password. */
  private async accountWithSecret(adminId: string) {
    const admin = await this.prisma.admin.findUnique({ where: { id: adminId }, include: { mailbox: { select: { passwordHash: true } } } });
    if (!admin) throw notFound('Your account');
    return admin;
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

  /**
   * Replaces the caller's recovery codes with a new set, shown once. Needs
   * the current password or a current authenticator code: a recovery code
   * is not accepted, so a leaked set cannot be used to mint a fresh one.
   */
  async regenerateRecoveryCodes(actor: Actor, dto: RecoveryCodesRegenerateDto, ctx: AuditContext): Promise<RecoveryCodesDto> {
    const admin = await this.accountWithSecret(actor.adminId);
    const hasPasskeys = (await this.webauthn.count({ kind: 'admin', id: admin.id })) > 0;
    if ((!admin.totpEnabledAt || !admin.totpSecretEnc) && !hasPasskeys) {
      throw conflict('mfa_not_enabled', 'Two-step sign-in is off, so there are no recovery codes. Turn it on first.');
    }
    const code = dto.code?.trim();
    const password = dto.currentPassword ?? '';
    if (!code && !password) {
      throw validationFailed(
        { currentPassword: 'Enter your current password, or a code from your authenticator app.' },
        'Confirm it is you before making new recovery codes.',
      );
    }
    let confirmed = false;
    if (password) confirmed = await this.passwords.verifyAccountPassword(admin, password);
    if (!confirmed && code && admin.totpSecretEnc) confirmed = await this.totp.verify(admin.id, admin.totpSecretEnc, code);
    if (!confirmed) {
      throw validationFailed(
        {
          ...(password ? { currentPassword: 'This password is not correct.' } : {}),
          ...(code ? { code: 'This code is not correct or has expired.' } : {}),
        },
        'No new recovery codes were made: the password or code is not correct.',
      );
    }
    const recovery = this.totp.newRecoveryCodes();
    await this.prisma.admin.update({ where: { id: admin.id }, data: { recoveryCodeHashes: recovery.hashes } });
    await this.audit.record(
      { action: 'auth.mfa_recovery_codes_regenerated', actor, targetType: 'admin', targetId: admin.id, target: admin.email },
      ctx,
    );
    return { recoveryCodes: recovery.codes };
  }

  /**
   * Turns two-step sign-in off for the caller. Needs the current password or
   * a current code (a recovery code works too), so someone who finds an
   * unlocked browser cannot quietly remove the second factor.
   */
  async mfaRemove(actor: Actor, dto: MfaRemoveDto, ctx: AuditContext): Promise<void> {
    const admin = await this.accountWithSecret(actor.adminId);
    const code = dto.code?.trim();
    const password = dto.currentPassword ?? '';
    if (!code && !password) {
      throw validationFailed(
        { currentPassword: 'Enter your current password, or a code from your authenticator app, to turn off two-step sign-in.' },
        'Confirm it is you before turning off two-step sign-in.',
      );
    }
    let confirmed = false;
    if (password) confirmed = await this.passwords.verifyAccountPassword(admin, password);
    if (!confirmed && code && admin.totpSecretEnc) {
      confirmed = await this.checkSecondFactor(admin.id, admin.totpSecretEnc, admin.recoveryCodeHashes, code);
    }
    if (!confirmed) {
      throw validationFailed(
        {
          ...(password ? { currentPassword: 'This password is not correct.' } : {}),
          ...(code ? { code: 'This code is not correct or has expired.' } : {}),
        },
        'Two-step sign-in was not turned off: the password or code is not correct.',
      );
    }
    // Recovery codes stay while passkeys remain: they are the way back in for those too.
    const keepsRecovery = (await this.webauthn.count({ kind: 'admin', id: actor.adminId })) > 0;
    await this.prisma.admin.update({
      where: { id: actor.adminId },
      data: {
        totpSecretEnc: null,
        totpPendingSecretEnc: null,
        totpEnabledAt: null,
        ...(keepsRecovery ? {} : { recoveryCodeHashes: [] }),
      },
    });
    await this.sessions.revokeAllForAdmin(actor.adminId, actor.sessionId);
    await this.audit.record(
      { action: 'auth.mfa_removed', actor, targetType: 'admin', targetId: actor.adminId, target: actor.email },
      ctx,
    );
  }
}

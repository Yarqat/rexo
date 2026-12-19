import { Injectable } from '@nestjs/common';
import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/server';
import { AuditService, type AuditContext } from '../../audit/audit.service';
import type { Actor } from '../../auth/actor';
import { type MeDto, toAdminProfile, toRoleDto } from '../../auth/auth.dto';
import { type LoginContext, mailboxUnavailable } from '../../auth/auth.service';
import { LINKED_MAILBOX_STATUS, linkedMailboxAllows } from '../../auth/mailbox-sign-in';
import { PasswordsService } from '../../auth/passwords.service';
import { type NewSession, SessionsService } from '../../auth/sessions.service';
import { TotpService } from '../../auth/totp.service';
import { forbidden, notFound, validationFailed } from '../../common/errors';
import { PrismaService } from '../../infra/prisma.service';
import { SsoPolicyService } from '../sso/sso-policy.service';
import { CampaignsSwitch } from '../../campaigns-switch/campaigns-switch.service';
import type { RegisteredPasskeyDto, RemovePasskeyDto } from './passkeys.dto';
import { invalidPasskey, type PasskeyDto, WebauthnService } from './webauthn.service';

/** Administrator passkeys: managing them, and signing in with one alone. */
@Injectable()
export class AdminPasskeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webauthn: WebauthnService,
    private readonly passwords: PasswordsService,
    private readonly totp: TotpService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly ssoPolicy: SsoPolicyService,
    private readonly campaigns: CampaignsSwitch,
  ) {}

  async list(actor: Actor): Promise<{ items: PasskeyDto[] }> {
    return { items: await this.webauthn.list({ kind: 'admin', id: actor.adminId }) };
  }

  async registrationOptions(actor: Actor): Promise<PublicKeyCredentialCreationOptionsJSON> {
    return this.webauthn.registrationOptions({ kind: 'admin', id: actor.adminId }, actor.email, actor.name);
  }

  async register(actor: Actor, name: string, response: unknown, ctx: AuditContext): Promise<RegisteredPasskeyDto> {
    const admin = await this.prisma.admin.findUnique({ where: { id: actor.adminId } });
    if (!admin) throw notFound('Your account');
    const hadSecondStep = admin.totpEnabledAt !== null || (await this.webauthn.count({ kind: 'admin', id: admin.id })) > 0;
    const passkey = await this.webauthn.register({ kind: 'admin', id: admin.id }, name, response);
    let recoveryCodes: string[] | undefined;
    if (!hadSecondStep && admin.recoveryCodeHashes.length === 0) {
      // The account just gained a second step; recovery codes are the way
      // back in if the passkey's device is lost.
      const recovery = this.totp.newRecoveryCodes();
      await this.prisma.admin.update({ where: { id: admin.id }, data: { recoveryCodeHashes: recovery.hashes } });
      recoveryCodes = recovery.codes;
    }
    // Other browsers signed in without the passkey are signed out, as when TOTP is turned on.
    await this.sessions.revokeAllForAdmin(admin.id, actor.sessionId);
    await this.audit.record(
      { action: 'auth.passkey_added', actor, targetType: 'admin', targetId: admin.id, target: admin.email, details: { name: passkey.name } },
      ctx,
    );
    return { passkey, ...(recoveryCodes ? { recoveryCodes } : {}) };
  }

  /** Needs the current password or a code, like turning off two-step sign-in. */
  async remove(actor: Actor, id: string, dto: RemovePasskeyDto, ctx: AuditContext): Promise<void> {
    // The mailbox's password is the current password of an account linked to a mailbox.
    const admin = await this.prisma.admin.findUnique({ where: { id: actor.adminId }, include: { mailbox: { select: { passwordHash: true } } } });
    if (!admin) throw notFound('Your account');
    const code = dto.code?.trim();
    const password = dto.currentPassword ?? '';
    if (!code && !password) {
      throw validationFailed(
        { currentPassword: 'Enter your current password, or a code from your authenticator app, to remove a passkey.' },
        'Confirm it is you before removing a passkey.',
      );
    }
    let confirmed = false;
    if (password) confirmed = await this.passwords.verifyAccountPassword(admin, password);
    if (!confirmed && code) confirmed = await this.checkCode(admin.id, admin.totpSecretEnc, admin.recoveryCodeHashes, code);
    if (!confirmed) {
      throw validationFailed(
        {
          ...(password ? { currentPassword: 'This password is not correct.' } : {}),
          ...(code ? { code: 'This code is not correct or has expired.' } : {}),
        },
        'The passkey was not removed: the password or code is not correct.',
      );
    }
    const removed = await this.webauthn.remove({ kind: 'admin', id: admin.id }, id);
    const remaining = await this.webauthn.count({ kind: 'admin', id: admin.id });
    if (remaining === 0 && !admin.totpEnabledAt) {
      await this.prisma.admin.update({ where: { id: admin.id }, data: { recoveryCodeHashes: [] } });
    }
    await this.sessions.revokeAllForAdmin(admin.id, actor.sessionId);
    await this.audit.record(
      { action: 'auth.passkey_removed', actor, targetType: 'admin', targetId: admin.id, target: admin.email, details: { name: removed.name } },
      ctx,
    );
  }

  private async checkCode(adminId: string, sealed: string | null, hashes: string[], code: string): Promise<boolean> {
    if (sealed && (await this.totp.verify(adminId, sealed, code))) return true;
    if (!this.totp.looksLikeRecoveryCode(code)) return false;
    const hash = this.totp.hashRecoveryCode(code);
    if (!hashes.includes(hash)) return false;
    const removed = await this.prisma.$executeRaw`
      UPDATE "admins"
      SET "recovery_code_hashes" = array_remove("recovery_code_hashes", ${hash})
      WHERE "id" = ${adminId}::uuid AND ${hash} = ANY("recovery_code_hashes")`;
    return removed === 1;
  }

  async passwordlessOptions(): Promise<{ challengeId: string; options: Record<string, unknown> }> {
    const { challengeId, options } = await this.webauthn.discoverableOptions();
    return { challengeId, options: options as unknown as Record<string, unknown> };
  }

  /** Signs in with a passkey alone. The passkey must have verified the person (PIN or biometrics). */
  async passwordlessLogin(challengeId: string, response: unknown, ctx: LoginContext): Promise<{ me: MeDto; session: NewSession }> {
    const row = await this.webauthn.verifyDiscoverable(challengeId, response);
    if (!row?.adminId) {
      await this.audit.recordQuietly({ action: 'auth.login_failed', actorLabel: 'passkey', details: { reason: 'bad_passkey' } }, ctx);
      throw invalidPasskey();
    }
    const admin = await this.prisma.admin.findUnique({
      where: { id: row.adminId },
      include: { roles: true, mailbox: { select: LINKED_MAILBOX_STATUS } },
    });
    if (!admin) throw invalidPasskey();
    if (admin.disabled) {
      throw forbidden('This account has been turned off. Ask the server owner to turn it back on.', 'account_disabled');
    }
    if (!linkedMailboxAllows(admin)) throw mailboxUnavailable();
    await this.campaigns.assertSignInAllowed(admin.roles);
    await this.ssoPolicy.assertLocalSignInAllowed(admin.id);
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
        details: { method: 'passkey' },
      },
      ctx,
    );
    return { me: { admin: toAdminProfile(updated), roles: admin.roles.map(toRoleDto) }, session };
  }
}

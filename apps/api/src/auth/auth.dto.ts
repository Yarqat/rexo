import type { Admin, AdminRole } from '@prisma/client';
import { IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;

  /** Six-digit code from the authenticator app, or a recovery code. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  totp?: string;

  /**
   * identity: the answer from the browser's passkey prompt
   * (`AuthenticationResponseJSON`), for the passkey offered in `passkeyOptions`.
   */
  @IsOptional()
  @IsObject()
  passkey?: Record<string, unknown>;
}

export class PasswordResetCheckDto {
  /** The token from a password reset link (the part after `#`). */
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  token!: string;
}

export class PasswordResetDto {
  /** The token from a password reset link (the part after `#`). */
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  token!: string;

  /** The new password: at least 10 characters. */
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;
}

export class PasswordResetInfoDto {
  /** The account the link is for. */
  email!: string;
  name!: string;
  /** The link stops working at this time. */
  expiresAt!: Date;
}

export class PasswordResetDoneDto {
  /** The account whose password was changed; sign in with it. */
  email!: string;
}

export class MfaConfirmDto {
  /** Six-digit code from the authenticator app. */
  @IsString()
  @MinLength(6)
  @MaxLength(16)
  code!: string;
}

export class MfaRemoveDto {
  /** Your current password. Either this or `code` is required. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  currentPassword?: string;

  /** A current six-digit code from the authenticator app, or a recovery code. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  code?: string;
}

export class RecoveryCodesRegenerateDto {
  /** Your current password. Either this or `code` is required. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  currentPassword?: string;

  /** A current six-digit code from the authenticator app (recovery codes are not accepted here). */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  code?: string;
}

export class RecoveryCodesDto {
  /** Shown once. The previous codes stop working. */
  recoveryCodes!: string[];
}

export class RoleDto {
  /** campaign_manager: campaigns only, in one organisation. */
  role!: 'owner' | 'org_admin' | 'domain_admin' | 'campaign_manager';
  /** Set for org_admin, domain_admin and campaign_manager. */
  organizationId!: string | null;
  /** Set for domain_admin. */
  domainId!: string | null;
}

export class AdminProfileDto {
  id!: string;
  email!: string;
  name!: string;
  disabled!: boolean;
  mfaEnabled!: boolean;
  createdAt!: Date;
  lastLoginAt!: Date | null;
  /**
   * True when the account signs in with a mailbox's own address and password
   * (campaign access given to a mailbox user). Its password is changed in
   * webmail, never here.
   */
  mailboxSignIn!: boolean;
}

export class OrganizationNameDto {
  id!: string;
  name!: string;
}

export class MeDto {
  admin!: AdminProfileDto;
  roles!: RoleDto[];
  /** GET /auth/me only: the organisations the roles refer to, by name. */
  organizations?: OrganizationNameDto[];
  /**
   * GET /auth/me only: whether marketing (campaigns) is turned on for this
   * server. While it is off the panel hides Campaigns and campaign routes
   * answer 409 campaigns_off.
   */
  campaignsEnabled?: boolean;
}

export class MfaEnrollDto {
  /** otpauth:// URL to show as a QR code. */
  otpauthUrl!: string;
  /** The same secret as text, for typing in by hand. */
  secret!: string;
}

export class MfaConfirmedDto {
  mfaEnabled!: boolean;
  /** Shown once. Each code signs in once if the authenticator is lost. */
  recoveryCodes!: string[];
}

export function toRoleDto(role: Pick<AdminRole, 'role' | 'organizationId' | 'domainId'>): RoleDto {
  return { role: role.role, organizationId: role.organizationId, domainId: role.domainId };
}

/** The only way an Admin row leaves the API: no hash, no TOTP secret, no recovery codes. */
export function toAdminProfile(admin: Admin): AdminProfileDto {
  return {
    id: admin.id,
    email: admin.email,
    name: admin.name,
    disabled: admin.disabled,
    mfaEnabled: admin.totpEnabledAt !== null,
    createdAt: admin.createdAt,
    lastLoginAt: admin.lastLoginAt,
    mailboxSignIn: admin.mailboxId !== null,
  };
}

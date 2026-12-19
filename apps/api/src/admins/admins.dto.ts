import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import type { RoleDto } from '../auth/auth.dto';

export class RoleInputDto {
  @IsIn(['owner', 'org_admin', 'domain_admin'])
  role!: 'owner' | 'org_admin' | 'domain_admin';

  /** Required for org_admin. */
  @IsOptional()
  @IsUUID()
  organizationId?: string | null;

  /** Required for domain_admin. */
  @IsOptional()
  @IsUUID()
  domainId?: string | null;
}

export class CreateAdminDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  /** At least 10 characters. */
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RoleInputDto)
  roles!: RoleInputDto[];
}

export class UpdateAdminDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  /**
   * New sign-in email address. A server owner may change anyone's; others
   * only their own, with `currentPassword`. Changing someone else's ends
   * their sessions and deletes their API tokens.
   */
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  /** New password. Changing your own (password or email) also needs `currentPassword`. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  currentPassword?: string;

  /** Turn the account off (true) or back on (false). */
  @IsOptional()
  @IsBoolean()
  disabled?: boolean;

  /** Replaces all of the administrator's roles. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RoleInputDto)
  roles?: RoleInputDto[];

  /** Remove two-step sign-in from the account, for someone who lost their authenticator and recovery codes. */
  @IsOptional()
  @IsBoolean()
  resetMfa?: boolean;
}

export class AdminDto {
  id!: string;
  email!: string;
  name!: string;
  disabled!: boolean;
  mfaEnabled!: boolean;
  /** How many passkeys the account has. A passkey is asked for as the second step of sign-in, like an authenticator code. */
  passkeys!: number;
  createdAt!: Date;
  lastLoginAt!: Date | null;
  roles!: RoleDto[];
}

export class PasswordResetLinkDto {
  /**
   * The one-time link to pass on. It opens the admin panel's "choose a new
   * password" page. Shown once: only a hash of its token is kept.
   */
  url!: string;
  /** The token in the link, for building it against another address. */
  token!: string;
  /** The link stops working at this time (24 hours after it is made), or once it is used. */
  expiresAt!: Date;
}

export class SignedOutDto {
  /** How many sessions were ended. */
  signedOut!: number;
}

export class AdminListDto {
  items!: AdminDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

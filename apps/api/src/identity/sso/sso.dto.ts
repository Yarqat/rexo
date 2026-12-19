import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class OidcConfigInputDto {
  /** The identity provider's issuer URL, e.g. https://login.example.com/realms/staff. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  issuer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  clientId?: string;

  /** Write only. Leave out to keep the stored one. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  clientSecret?: string;

  /** Space separated. Default `openid email profile`. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  scopes?: string;

  /** Claim holding the email address. Default `email`. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  emailClaim?: string;

  /** Refuse sign-in unless the provider says the address is verified (`email_verified`). Default true. */
  @IsOptional()
  @IsBoolean()
  requireVerifiedEmail?: boolean;
}

export class GroupMappingDto {
  /** Group DN as the directory lists it in the group attribute. */
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  group!: string;

  @IsUUID()
  organizationId!: string;
}

export class LdapConfigInputDto {
  /** ldaps://host:636, or ldap://host:389 with `startTls`. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  url?: string;

  @IsOptional()
  @IsBoolean()
  startTls?: boolean;

  /** Service account used to search for people. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  bindDn?: string;

  /** Write only. Leave out to keep the stored one. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  bindPassword?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  baseDn?: string;

  /** `{username}` is replaced by what was typed (escaped). Default `(|(uid={username})(mail={username}))`. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  userFilter?: string;

  /** Default `mail`. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  emailAttribute?: string;

  /** Default `memberOf`. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  groupAttribute?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => GroupMappingDto)
  groupMappings?: GroupMappingDto[];
}

export class AutoProvisionDto {
  @IsBoolean()
  enabled!: boolean;

  /** New administrators become administrators of this organisation. */
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  organizationId!: string | null;
}

export class CreateSsoProviderDto {
  @IsIn(['oidc', 'ldap'])
  kind!: 'oidc' | 'ldap';

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => OidcConfigInputDto)
  oidc?: OidcConfigInputDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => LdapConfigInputDto)
  ldap?: LdapConfigInputDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => AutoProvisionDto)
  autoProvision?: AutoProvisionDto;
}

export class UpdateSsoProviderDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => OidcConfigInputDto)
  oidc?: OidcConfigInputDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => LdapConfigInputDto)
  ldap?: LdapConfigInputDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => AutoProvisionDto)
  autoProvision?: AutoProvisionDto;
}

export class SsoSettingsUpdateDto {
  @IsOptional()
  @IsBoolean()
  requireSso?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  breakGlassAdminIds?: string[];
}

export class LdapLoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(254)
  username!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;
}

export class OidcPublicConfigDto {
  issuer!: string;
  clientId!: string;
  clientSecretSet!: boolean;
  clientSecretLast4!: string | null;
  scopes!: string;
  emailClaim!: string;
  requireVerifiedEmail!: boolean;
  /** Give this to the identity provider as the allowed redirect (callback) address. */
  redirectUri!: string;
}

export class LdapPublicConfigDto {
  url!: string;
  startTls!: boolean;
  bindDn!: string;
  bindPasswordSet!: boolean;
  bindPasswordLast4!: string | null;
  baseDn!: string;
  userFilter!: string;
  emailAttribute!: string;
  groupAttribute!: string;
  groupMappings!: GroupMappingDto[];
}

export class SsoProviderDto {
  id!: string;
  kind!: 'oidc' | 'ldap';
  name!: string;
  enabled!: boolean;
  oidc!: OidcPublicConfigDto | null;
  ldap!: LdapPublicConfigDto | null;
  autoProvision!: AutoProvisionDto;
  createdAt!: Date;
  updatedAt!: Date;
}

export class SsoProviderListDto {
  items!: SsoProviderDto[];
}

export class SsoSettingsDto {
  requireSso!: boolean;
  breakGlassAdminIds!: string[];
}

export class SsoTestResultDto {
  ok!: boolean;
  message!: string;
}

export class PublicSsoProviderDto {
  id!: string;
  kind!: 'oidc' | 'ldap';
  name!: string;
}

export class PublicSsoDto {
  providers!: PublicSsoProviderDto[];
  requireSso!: boolean;
}

export class SsoStartDto {
  /** Send the browser here. */
  url!: string;
}

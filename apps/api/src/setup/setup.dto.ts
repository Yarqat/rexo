import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import type { AdminProfileDto, RoleDto } from '../auth/auth.dto';

export class BootstrapDto {
  /** The one-time setup token printed by the installer. */
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  token!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  organizationName!: string;
}

export class SetupStatusDto {
  /** True until the owner account has been created. */
  needsSetup!: boolean;
}

export class BootstrapOrganizationDto {
  id!: string;
  name!: string;
  slug!: string;
}

export class BootstrapResultDto {
  admin!: AdminProfileDto;
  roles!: RoleDto[];
  organization!: BootstrapOrganizationDto;
}

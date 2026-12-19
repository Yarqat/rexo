import { IsEmail, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';

export class CampaignAccessQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

/**
 * Give someone campaign access in one organisation.
 *
 * - `signIn: "mailbox"` with `mailboxId`: they sign in to the admin panel with
 *   that mailbox's address and its own password. The organisation is the
 *   mailbox's.
 * - `signIn: "separate"` with `email`, `name` and `password`: a new admin-panel
 *   account. `organizationId` is needed when the caller has more than one.
 *
 * When an account with that email address already exists (and the caller may
 * manage it), campaign access is added to it instead; `password` is then ignored.
 */
export class GrantCampaignAccessDto {
  @IsIn(['mailbox', 'separate'])
  signIn!: 'mailbox' | 'separate';

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsUUID()
  mailboxId?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  /** At least 10 characters. For a new separate sign-in only. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  password?: string;
}

export class RevokeCampaignAccessQueryDto {
  /** Only this organisation. Leave out to remove every campaign access the caller can manage. */
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  /**
   * "true": when a separate sign-in is left with no access at all, delete
   * the account too. An account that signs in with a mailbox is always
   * deleted once it has no access left.
   */
  @IsOptional()
  @IsIn(['true', 'false'])
  deleteAccount?: 'true' | 'false';
}

export class CampaignPersonDto {
  adminId!: string;
  name!: string;
  email!: string;
  /** `mailbox`: signs in with their mailbox address and password. `separate`: their own admin-panel sign-in. */
  signIn!: 'mailbox' | 'separate';
  organizationId!: string;
  organizationName!: string;
  /** When campaign access in this organisation was given. */
  grantedAt!: Date;
  lastLoginAt!: Date | null;
  disabled!: boolean;
  mfaEnabled!: boolean;
  /** The account can also do other things in the admin panel (it has other roles). */
  otherAccess!: boolean;
}

export class CampaignPersonListDto {
  items!: CampaignPersonDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class RevokedCampaignAccessDto {
  ok!: boolean;
  /** The account itself was deleted (it had no other access). */
  accountDeleted!: boolean;
}

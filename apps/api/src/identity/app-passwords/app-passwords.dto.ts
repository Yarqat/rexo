import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateAppPasswordDto {
  /** A name that says where it is used, e.g. "Phone". */
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  /**
   * encrypted-storage: what this webmail session signs in with (the mailbox
   * password, or webmail's own credential). For a mailbox with encrypted
   * storage it opens the key, so the new app password can open the mail too.
   */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  credential?: string;
}

export class MailboxPasswordDto {
  @IsString()
  @MaxLength(1024)
  password!: string;
}

export class OrganizationIdentityUpdateDto {
  /** When true the mailbox password works only in webmail; mail apps need app passwords. */
  @IsBoolean()
  requireAppPasswords!: boolean;
}

export class OrganizationIdentityDto {
  organizationId!: string;
  requireAppPasswords!: boolean;
}

export class AdminAppPasswordItemDto {
  id!: string;
  name!: string;
  /** `app`: made by the mailbox's user for a mail app. `webmail`: a webmail sign-in while app passwords are required. */
  kind!: 'app' | 'webmail';
  createdAt!: Date;
  expiresAt!: Date | null;
  /** `password_changed`: made before the mailbox password was last changed, so it no longer works. */
  stoppedReason!: 'password_changed' | null;
}

export class AdminAppPasswordListDto {
  items!: AdminAppPasswordItemDto[];
}

import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { EncryptionState } from './keys';

export type EncryptionChoice = 'organization' | 'on' | 'off';

/** A mailbox's encrypted storage, as the admin panel shows it. */
export class MailboxEncryptionDto {
  /**
   * `on`: new mail is encrypted with the person's key. `waiting`: switched on,
   * the keys are made at the person's next webmail sign-in. `locked`: an
   * administrator reset the password, so only the person's recovery key can
   * open the encrypted mail. `off`: not switched on.
   */
  state!: EncryptionState;
  /** `organization` follows the organisation's switch; `on` or `off` is this mailbox's own choice. */
  choice!: EncryptionChoice;
  /** True when the mailbox has keys, so mail stored while it was on stays encrypted even if it is off now. */
  keys!: boolean;
  /** True once the person confirmed they saved their recovery key. */
  recoveryKeySaved!: boolean;
}

export class UpdateMailboxEncryptionDto {
  /** `organization` follows the organisation's switch. */
  @IsIn(['organization', 'on', 'off'])
  choice!: EncryptionChoice;
}

export class OrganizationEncryptionCountsDto {
  /** Personal mailboxes (shared mailboxes are never encrypted). */
  mailboxes!: number;
  on!: number;
  waiting!: number;
  locked!: number;
  off!: number;
}

export class OrganizationEncryptionDto {
  organizationId!: string;
  /** Off by default. */
  encryptedStorage!: boolean;
  counts!: OrganizationEncryptionCountsDto;
}

export class UpdateOrganizationEncryptionDto {
  @IsBoolean()
  encryptedStorage!: boolean;
}

// --- webmail (internal API) ------------------------------------------------------

export class EncryptionPasswordDto {
  @IsString()
  @MaxLength(1024)
  password!: string;
}

/** A credential webmail signs in to IMAP with: the mailbox password, or a credential the API issued. */
export class EncryptionCredentialDto {
  @IsString()
  @MaxLength(1024)
  credential!: string;
}

export class RecoverDto {
  @IsString()
  @MaxLength(200)
  recoveryKey!: string;

  /** The mailbox password the person signs in with now. */
  @IsString()
  @MaxLength(1024)
  password!: string;

  /** What this webmail session signs in to IMAP with, when that is not the password itself. */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  sessionCredential?: string;
}

export class StartOverDto {
  @IsString()
  @MaxLength(1024)
  password!: string;

  /** Must be true: mail encrypted with the lost keys stays unreadable. */
  @IsBoolean()
  confirm!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  sessionCredential?: string;
}

export class ChangePasswordDto {
  @IsString()
  @MaxLength(1024)
  currentPassword!: string;

  @IsString()
  @MaxLength(1024)
  newPassword!: string;
}

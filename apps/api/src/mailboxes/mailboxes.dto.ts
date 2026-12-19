import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';
import { MailboxEncryptionDto } from '../encryption/encryption.dto';
import { MAX_QUOTA_MB } from '../domains/domains.dto';

export class CreateMailboxDto {
  @IsUUID()
  domainId!: string;

  /** The part before the @. Stored in lowercase. */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  localPart!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  /** At least 10 characters, at most 72. */
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;

  /** Size limit in MB; 0 means unlimited. Defaults to the domain's default. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MB)
  quotaMb?: number;
}

export class UpdateMailboxDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_QUOTA_MB)
  quotaMb?: number;

  /**
   * Every kind of sign-in at once: false turns webmail, mail apps and
   * sending from apps off, true turns all three on. Mail is still delivered.
   * Kept for older clients; cannot be combined with the three switches below.
   */
  @IsOptional()
  @IsBoolean()
  canLogin?: boolean;

  /** False blocks sending only. */
  @IsOptional()
  @IsBoolean()
  canSend?: boolean;

  /** Sign-in to webmail (and the calendar and contacts it shows). */
  @IsOptional()
  @IsBoolean()
  loginWebmail?: boolean;

  /** Sign-in from mail apps: reading mail over IMAP, and filters over ManageSieve. */
  @IsOptional()
  @IsBoolean()
  loginImap?: boolean;

  /** Sign-in from apps and devices to send mail (SMTP submission, ports 465 and 587). */
  @IsOptional()
  @IsBoolean()
  loginSmtp?: boolean;

  /** False refuses incoming mail during the SMTP conversation (550 5.2.1). */
  @IsOptional()
  @IsBoolean()
  canReceive?: boolean;
}

export class SetMailboxPasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  password!: string;

  /**
   * Required when the mailbox has encrypted storage keys: the mailbox's
   * address, typed to confirm that its encrypted mail becomes unreadable
   * until the person enters their recovery key.
   */
  @IsOptional()
  @IsString()
  @MaxLength(320)
  confirmAddress?: string;
}

export class MailboxListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class MailboxDto {
  id!: string;
  domainId!: string;
  /** Full lowercase address. */
  address!: string;
  localPart!: string;
  displayName!: string;
  /** 0 means unlimited. */
  quotaMb!: number;
  /**
   * Mail stored, in MB to one decimal place, as counted by Dovecot. Null
   * when it is not known: the figures are missing or more than 30 minutes
   * old, or the mailbox is newer than the last count. Null never means empty.
   */
  usedMb!: number | null;
  /** When Dovecot last counted usage. Null when there are no figures at all. */
  usageUpdatedAt!: Date | null;
  /**
   * True while any of the three sign-in switches is on. Sign-in is also
   * blocked while its domain or organisation is suspended.
   */
  canLogin!: boolean;
  /** The mailbox's own switch. Sending is also blocked while its domain is unverified or suspended. */
  canSend!: boolean;
  /** Sign-in to webmail. */
  loginWebmail!: boolean;
  /** Sign-in from mail apps (IMAP and ManageSieve). */
  loginImap!: boolean;
  /** Sign-in from apps to send mail (SMTP submission). */
  loginSmtp!: boolean;
  /** False: incoming mail is refused. */
  canReceive!: boolean;
  /** Encrypted storage: on, waiting for the person's first sign-in, locked after a reset, or off. */
  encryption!: MailboxEncryptionDto;
  createdAt!: Date;
}

export class MailboxListDto {
  items!: MailboxDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class DeletedMailboxDto {
  ok!: boolean;
  /** Always true: deleting a mailbox never deletes its mail. */
  mailKeptOnDisk!: boolean;
  /**
   * Where the mail still is, relative to /var/vmail on the server:
   * `<domain id>/<mailbox id>/` (mailboxes created before Rexo named folders
   * by id keep `<domain>/<local part>/`).
   */
  maildir!: string;
  /** What happened and what to do about the mail that is left. */
  message!: string;
}

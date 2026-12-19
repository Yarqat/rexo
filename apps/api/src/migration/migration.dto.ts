import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';
import { PROVIDER_IDS } from './presets';

export const MIGRATION_STATUSES = ['ready', 'queued', 'running', 'synced', 'failed', 'cancelled', 'finished'] as const;
export type MigrationStatus = (typeof MIGRATION_STATUSES)[number];

export class FolderMappingDto {
  /** The folder's name at the old provider, e.g. `[Gmail]/Sent Mail`. */
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  from!: string;

  /** The Rexo folder its mail goes into, e.g. `Sent`. */
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  to!: string;
}

/** The old provider's IMAP server and the account on it. */
export class MigrationSourceDto {
  /** gmail, microsoft, yahoo, icloud, zoho or other. */
  @IsIn(PROVIDER_IDS)
  provider!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(253)
  host!: string;

  /** 993 (imaps), 143 (starttls), or 1024 to 65535. */
  @IsInt()
  @Min(1)
  @Max(65535)
  port!: number;

  /** The connection is always encrypted. */
  @IsIn(['imaps', 'starttls'])
  tls!: 'imaps' | 'starttls';

  @IsString()
  @MinLength(1)
  @MaxLength(320)
  username!: string;

  /** The account's password or app password. Stored encrypted; never returned. */
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password!: string;

  /** Only folders below this one at the old server, e.g. `INBOX` for servers that put every folder under it. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  listPrefix?: string;
}

export class FolderRulesDto {
  /** Folders at the old provider to skip: names, masks with * and ?, or special-use names such as `\\All`. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  exclude?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => FolderMappingDto)
  folderMap?: FolderMappingDto[];
}

export class CreateMigrationDto extends FolderRulesDto {
  @IsUUID()
  mailboxId!: string;

  @ValidateNested()
  @Type(() => MigrationSourceDto)
  source!: MigrationSourceDto;

  /** Start the first copy straight away (default true). */
  @IsOptional()
  @IsBoolean()
  startNow?: boolean;
}

export class TestMigrationDto {
  @IsUUID()
  mailboxId!: string;

  @ValidateNested()
  @Type(() => MigrationSourceDto)
  source!: MigrationSourceDto;
}

export class UpdateMigrationDto extends FolderRulesDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(320)
  username?: string;

  /** A new password or app password for the old server. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password?: string;
}

export class RunMigrationDto {
  /** The last copy before the move: the old server's password is deleted once it finishes. */
  @IsOptional()
  @IsBoolean()
  final?: boolean;
}

export class BulkMigrationDto extends FolderRulesDto {
  /**
   * One line per mailbox: `rexo mailbox, old address or user name, password`,
   * optionally followed by `server, port, encryption` when they differ from
   * the defaults below. A first line naming the columns is skipped.
   */
  @IsString()
  @MinLength(1)
  @MaxLength(1_000_000)
  csv!: string;

  @IsIn(PROVIDER_IDS)
  provider!: string;

  /** Default server for lines that do not name one. */
  @IsOptional()
  @IsString()
  @MaxLength(253)
  host?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsIn(['imaps', 'starttls'])
  tls?: 'imaps' | 'starttls';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  listPrefix?: string;

  /** Check every line and report, without creating anything. */
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @IsBoolean()
  startNow?: boolean;
}

export class MigrationListQueryDto extends ListQueryDto {
  @IsOptional()
  @IsUUID()
  mailboxId?: string;

  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @IsOptional()
  @IsIn(MIGRATION_STATUSES)
  status?: MigrationStatus;
}

export class MigrationSettingsUpdateDto {
  /** Mailbox users of this organisation may move their own mail in from webmail. */
  @IsBoolean()
  allowSelfService!: boolean;
}

export class InternalCreateMigrationDto {
  @ValidateNested()
  @Type(() => MigrationSourceDto)
  source!: MigrationSourceDto;

  @IsOptional()
  @IsBoolean()
  startNow?: boolean;
}

export class InternalTestMigrationDto {
  @ValidateNested()
  @Type(() => MigrationSourceDto)
  source!: MigrationSourceDto;
}

export class InternalUpdateMigrationDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  password?: string;
}

// --- responses ---------------------------------------------------------------

export class MigrationDto {
  id!: string;
  organizationId!: string;
  domainId!: string;
  mailboxId!: string;
  mailboxAddress!: string;
  provider!: string;
  host!: string;
  port!: number;
  tls!: string;
  username!: string;
  /** False once the migration is finished: the old server's password has been deleted. */
  passwordSet!: boolean;
  listPrefix!: string;
  exclude!: string[];
  folderMap!: FolderMappingDto[];
  status!: MigrationStatus;
  /** True while a stop has been asked for but the copy has not stopped yet. */
  cancelRequested!: boolean;
  /** True when the current or next copy is the final one. */
  finishAfterRun!: boolean;
  runs!: number;
  /** Messages at the old provider, counted at the start of the last copy (skipped folders left out). Null when unknown. */
  sourceMessages!: number | null;
  /** Messages copied by the current or last copy. */
  copiedMessages!: number;
  /** Messages copied by all copies together. */
  totalCopied!: number;
  lastStartedAt!: Date | null;
  lastFinishedAt!: Date | null;
  lastError!: string | null;
  lastNote!: string | null;
  selfService!: boolean;
  createdBy!: string;
  credentialsDeletedAt!: Date | null;
  createdAt!: Date;
}

export class MigrationListDto {
  items!: MigrationDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class MigrationTestFolderDto {
  name!: string;
  messages!: number;
}

export class MigrationTestResultDto {
  ok!: boolean;
  /** Why signing in failed, in plain words. */
  message!: string | null;
  folders!: MigrationTestFolderDto[];
}

export class BulkRowResultDto {
  line!: number;
  mailbox!: string;
  username!: string;
  ok!: boolean;
  error!: string | null;
  migrationId!: string | null;
}

export class BulkResultDto {
  dryRun!: boolean;
  created!: number;
  rows!: BulkRowResultDto[];
}

export class MigrationSettingsDto {
  organizationId!: string;
  organizationName!: string;
  allowSelfService!: boolean;
}

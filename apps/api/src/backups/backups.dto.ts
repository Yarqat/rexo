import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ListQueryDto } from '../common/pagination.dto';

export const STORAGE_PROVIDERS = ['aws', 'b2', 'wasabi', 'r2', 'minio', 's3', 'sftp'] as const;
export type StorageProvider = (typeof STORAGE_PROVIDERS)[number];

export class UpsertBackupConfigDto {
  /** s3 for any S3-compatible storage, sftp for your own server. */
  @IsIn(['s3', 'sftp'])
  storage!: 's3' | 'sftp';

  /** Which service, for the panel's help: aws, b2, wasabi, r2, minio, s3 (other) or sftp. */
  @IsIn(STORAGE_PROVIDERS)
  provider!: StorageProvider;

  /** S3: the storage address without https://, e.g. s3.eu-central-1.amazonaws.com. */
  @IsOptional()
  @IsString()
  @MaxLength(260)
  endpoint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(63)
  bucket?: string;

  /** S3: a folder inside the bucket, so one bucket can hold several servers. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  prefix?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  region?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  accessKeyId?: string;

  /** Stored encrypted and never shown again. Leave out to keep the saved one. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  secretAccessKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(253)
  sftpHost?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  sftpPort?: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  sftpUser?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  sftpPath?: string;

  /** Make a new SSH key for the backup server (the old one stops working once removed there). */
  @IsOptional()
  @IsBoolean()
  regenerateSshKey?: boolean;

  /** Forget the backup server's saved fingerprint and trust the one it shows next time. */
  @IsOptional()
  @IsBoolean()
  forgetHostKey?: boolean;

  @IsOptional()
  @IsBoolean()
  scheduleEnabled?: boolean;

  /** Daily backup time, UTC. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(23)
  scheduleHour?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(59)
  scheduleMinute?: number;

  /** How many daily, weekly and monthly backups to keep. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  keepDaily?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(260)
  keepWeekly?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  keepMonthly?: number;

  /**
   * First setup only: the password of a repository that already exists (for
   * example this server's backups, after a reinstall). Leave out to have a
   * new one made, which is shown once.
   */
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(1024)
  repositoryPassword?: string;
}

export class RestoreMailboxDto {
  /** A snapshot id from GET /backups/snapshots. */
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  snapshotId!: string;

  @IsUUID()
  mailboxId!: string;
}

export class BackupRunsQueryDto extends ListQueryDto {
  @IsOptional()
  @IsIn(['backup', 'check', 'connect', 'restore_mailbox'])
  kind?: string;
}

// --- responses ---------------------------------------------------------------

export class BackupConfigDto {
  storage!: string;
  provider!: string;
  endpoint!: string | null;
  bucket!: string | null;
  prefix!: string;
  region!: string | null;
  accessKeyId!: string | null;
  secretAccessKeySet!: boolean;
  /** The last four characters of the saved secret, to tell keys apart. */
  secretAccessKeyLast4!: string | null;
  sftpHost!: string | null;
  sftpPort!: number | null;
  sftpUser!: string | null;
  sftpPath!: string | null;
  /** Add this line to the backup server's ~/.ssh/authorized_keys. */
  sshPublicKey!: string | null;
  /** True once the backup server's fingerprint has been saved. */
  sftpHostKnown!: boolean;
  /** The repository address restic uses, for `rexo restore --from-remote`. */
  repositoryAddress!: string;
  scheduleEnabled!: boolean;
  scheduleHour!: number;
  scheduleMinute!: number;
  keepDaily!: number;
  keepWeekly!: number;
  keepMonthly!: number;
  /** When the storage was last reached successfully. */
  connectedAt!: Date | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class SavedBackupConfigDto {
  config!: BackupConfigDto;
  /** Only when a new repository password was just made: shown this once. */
  repositoryPassword!: string | null;
}

export class BackupRunDto {
  id!: string;
  kind!: string;
  trigger!: string;
  status!: string;
  requestedBy!: string;
  snapshotId!: string | null;
  filesNew!: number | null;
  bytesAdded!: number | null;
  totalBytes!: number | null;
  mailboxId!: string | null;
  mailboxAddress!: string | null;
  restoreFolder!: string | null;
  error!: string | null;
  note!: string | null;
  startedAt!: Date | null;
  finishedAt!: Date | null;
  createdAt!: Date;
}

export class BackupRunListDto {
  items!: BackupRunDto[];
  total!: number;
  page!: number;
  pageSize!: number;
}

export class BackupOverviewDto {
  /** False when this server's backup service is not set up (an older install). */
  available!: boolean;
  config!: BackupConfigDto | null;
  lastSuccessAt!: Date | null;
  lastBackup!: BackupRunDto | null;
  running!: BackupRunDto | null;
  nextRunAt!: Date | null;
  /** Something the owner should act on, in plain words. */
  warning!: string | null;
}

export class SnapshotDto {
  id!: string;
  shortId!: string;
  time!: string | null;
  totalBytes!: number | null;
}

export class SnapshotListDto {
  items!: SnapshotDto[];
}

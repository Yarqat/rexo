/**
 * The admin panel's calls for moving mail in from other providers
 * (/migrations) and for remote backups (/backups). Shapes match
 * apps/api/src/migration/migration.dto.ts and apps/api/src/backups/backups.dto.ts;
 * test/contract checks them against the real API.
 */

import type { Http } from "./client";
import { api } from "./index";
import type { ListParams, Ok, Paged } from "./types";

export type TlsMode = "imaps" | "starttls";
export type MigrationStatus = "ready" | "queued" | "running" | "synced" | "failed" | "cancelled" | "finished";

export interface FolderMapping {
  from: string;
  to: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  host: string;
  port: number;
  tls: TlsMode;
  usernameHint: string;
  notes: string[];
  helpUrl: string | null;
  exclude: string[];
  folderMap: FolderMapping[];
}

export interface MigrationSource {
  provider: string;
  host: string;
  port: number;
  tls: TlsMode;
  username: string;
  password: string;
  listPrefix?: string;
}

export interface Migration {
  id: string;
  organizationId: string;
  domainId: string;
  mailboxId: string;
  mailboxAddress: string;
  provider: string;
  host: string;
  port: number;
  tls: string;
  username: string;
  passwordSet: boolean;
  listPrefix: string;
  exclude: string[];
  folderMap: FolderMapping[];
  status: MigrationStatus;
  cancelRequested: boolean;
  finishAfterRun: boolean;
  runs: number;
  sourceMessages: number | null;
  copiedMessages: number;
  totalCopied: number;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastError: string | null;
  lastNote: string | null;
  selfService: boolean;
  createdBy: string;
  credentialsDeletedAt: string | null;
  createdAt: string;
}

export interface MigrationCreateInput {
  mailboxId: string;
  source: MigrationSource;
  exclude?: string[];
  folderMap?: FolderMapping[];
  startNow?: boolean;
}

export interface MigrationUpdateInput {
  username?: string;
  password?: string;
  exclude?: string[];
  folderMap?: FolderMapping[];
}

export interface MigrationListParams extends ListParams {
  mailboxId?: string;
  organizationId?: string;
  status?: MigrationStatus;
}

export interface MigrationTestResult {
  ok: boolean;
  message: string | null;
  folders: { name: string; messages: number }[];
}

export interface BulkMigrationInput {
  csv: string;
  provider: string;
  host?: string;
  port?: number;
  tls?: TlsMode;
  listPrefix?: string;
  exclude?: string[];
  folderMap?: FolderMapping[];
  dryRun?: boolean;
  startNow?: boolean;
}

export interface BulkRowResult {
  line: number;
  mailbox: string;
  username: string;
  ok: boolean;
  error: string | null;
  migrationId: string | null;
}

export interface BulkResult {
  dryRun: boolean;
  created: number;
  rows: BulkRowResult[];
}

export interface MigrationSettings {
  organizationId: string;
  organizationName: string;
  allowSelfService: boolean;
}

export type StorageProvider = "aws" | "b2" | "wasabi" | "r2" | "minio" | "s3" | "sftp";

export interface BackupConfig {
  storage: "s3" | "sftp";
  provider: StorageProvider;
  endpoint: string | null;
  bucket: string | null;
  prefix: string;
  region: string | null;
  accessKeyId: string | null;
  secretAccessKeySet: boolean;
  secretAccessKeyLast4: string | null;
  sftpHost: string | null;
  sftpPort: number | null;
  sftpUser: string | null;
  sftpPath: string | null;
  sshPublicKey: string | null;
  sftpHostKnown: boolean;
  repositoryAddress: string;
  scheduleEnabled: boolean;
  scheduleHour: number;
  scheduleMinute: number;
  keepDaily: number;
  keepWeekly: number;
  keepMonthly: number;
  connectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BackupConfigInput {
  storage: "s3" | "sftp";
  provider: StorageProvider;
  endpoint?: string;
  bucket?: string;
  prefix?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sftpHost?: string;
  sftpPort?: number;
  sftpUser?: string;
  sftpPath?: string;
  regenerateSshKey?: boolean;
  forgetHostKey?: boolean;
  scheduleEnabled?: boolean;
  scheduleHour?: number;
  scheduleMinute?: number;
  keepDaily?: number;
  keepWeekly?: number;
  keepMonthly?: number;
  repositoryPassword?: string;
}

export interface SavedBackupConfig {
  config: BackupConfig;
  /** Only right after the first setup: shown this once. */
  repositoryPassword: string | null;
}

export type BackupRunKind = "backup" | "check" | "connect" | "restore_mailbox";

export interface BackupRun {
  id: string;
  kind: BackupRunKind;
  trigger: "manual" | "schedule";
  status: "queued" | "running" | "succeeded" | "failed";
  requestedBy: string;
  snapshotId: string | null;
  filesNew: number | null;
  bytesAdded: number | null;
  totalBytes: number | null;
  mailboxId: string | null;
  mailboxAddress: string | null;
  restoreFolder: string | null;
  error: string | null;
  note: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface BackupOverview {
  available: boolean;
  config: BackupConfig | null;
  lastSuccessAt: string | null;
  lastBackup: BackupRun | null;
  running: BackupRun | null;
  nextRunAt: string | null;
  warning: string | null;
}

export interface Snapshot {
  id: string;
  shortId: string;
  time: string | null;
  totalBytes: number | null;
}

const id = (value: string) => encodeURIComponent(value);

export function createMigrationBackupApi(http: Http) {
  return {
    migrations: {
      providers: () => http.get<ProviderPreset[]>("/migrations/providers"),
      list: (params?: MigrationListParams) => http.get<Paged<Migration>>("/migrations", { query: params }),
      get: (migrationId: string) => http.get<Migration>(`/migrations/${id(migrationId)}`),
      /** Signs in to the old server and lists its folders. Copies nothing. */
      test: (mailboxId: string, source: MigrationSource) => http.post<MigrationTestResult>("/migrations/test", { body: { mailboxId, source } }),
      create: (input: MigrationCreateInput) => http.post<Migration>("/migrations", { body: input }),
      update: (migrationId: string, input: MigrationUpdateInput) => http.patch<Migration>(`/migrations/${id(migrationId)}`, { body: input }),
      /** Copies what is new since the last copy. With `final`, the old server's password is deleted when it finishes. */
      run: (migrationId: string, final = false) => http.post<Migration>(`/migrations/${id(migrationId)}/run`, { body: final ? { final: true } : {} }),
      cancel: (migrationId: string) => http.post<Migration>(`/migrations/${id(migrationId)}/cancel`),
      finish: (migrationId: string) => http.post<Migration>(`/migrations/${id(migrationId)}/finish`),
      remove: (migrationId: string) => http.delete<Ok>(`/migrations/${id(migrationId)}`),
      bulk: (input: BulkMigrationInput) => http.post<BulkResult>("/migrations/bulk", { body: input }),
      settings: () => http.get<MigrationSettings[]>("/migrations/settings"),
      updateSettings: (organizationId: string, allowSelfService: boolean) =>
        http.put<MigrationSettings>(`/migrations/settings/${id(organizationId)}`, { body: { allowSelfService } }),
    },
    backups: {
      overview: () => http.get<BackupOverview>("/backups"),
      save: (input: BackupConfigInput) => http.put<SavedBackupConfig>("/backups/config", { body: input }),
      remove: () => http.delete<Ok>("/backups/config"),
      run: () => http.post<BackupRun>("/backups/run"),
      check: () => http.post<BackupRun>("/backups/check"),
      connect: () => http.post<BackupRun>("/backups/connect"),
      runs: (params?: ListParams & { kind?: BackupRunKind }) => http.get<Paged<BackupRun>>("/backups/runs", { query: params }),
      snapshots: () => http.get<{ items: Snapshot[] }>("/backups/snapshots"),
      restoreMailbox: (snapshotId: string, mailboxId: string) =>
        http.post<BackupRun>("/backups/restore-mailbox", { body: { snapshotId, mailboxId } }),
    },
  };
}

export type MigrationBackupApi = ReturnType<typeof createMigrationBackupApi>;

// Shares the panel's HTTP client, so an ended session is handled in one place.
export const mbApi = createMigrationBackupApi(api.http);

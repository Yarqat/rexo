/**
 * Small pure helpers for the "Move mail in" and "Remote backups" screens:
 * turning folder rules into editable text and back, describing progress, and
 * the storage addresses of the common S3-compatible services.
 */

import type { FolderMapping, Migration, MigrationStatus, StorageProvider } from "./api/migration-backup";

/** One folder or mask per line; blank lines dropped. */
export function parseExcludeText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function formatExcludeText(exclude: string[]): string {
  return exclude.join("\n");
}

/** Lines like `[Gmail]/Sent Mail -> Sent`. Returns the mappings, or the first line that is not one. */
export function parseMapText(text: string): { mappings: FolderMapping[]; badLine: number | null } {
  const mappings: FolderMapping[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    const at = line.lastIndexOf("->");
    const from = at === -1 ? "" : line.slice(0, at).trim();
    const to = at === -1 ? "" : line.slice(at + 2).trim();
    if (!from || !to) return { mappings, badLine: i + 1 };
    mappings.push({ from, to });
  }
  return { mappings, badLine: null };
}

export function formatMapText(mappings: FolderMapping[]): string {
  return mappings.map((m) => `${m.from} -> ${m.to}`).join("\n");
}

export const MIGRATION_STATUS_LABEL: Record<MigrationStatus, string> = {
  ready: "Not started",
  queued: "Waiting to start",
  running: "Copying",
  synced: "Copied, can catch up",
  failed: "Stopped with a problem",
  cancelled: "Stopped",
  finished: "Finished",
};

export function isActive(status: MigrationStatus): boolean {
  return status === "queued" || status === "running";
}

/** A one-line description of how far a copy has got. */
export function progressText(m: Pick<Migration, "status" | "copiedMessages" | "sourceMessages" | "totalCopied">): string {
  const n = (value: number) => value.toLocaleString("en-GB");
  if (m.status === "running") {
    return m.sourceMessages ? `${n(m.copiedMessages)} copied so far, of about ${n(m.sourceMessages)} at the old provider` : `${n(m.copiedMessages)} copied so far`;
  }
  if (m.status === "queued") return "Waiting for its turn";
  if (m.totalCopied === 0) return "Nothing copied yet";
  return `${n(m.totalCopied)} copied in total`;
}

/** Percentage for a progress bar, or null when the total is not known. */
export function progressPercent(m: Pick<Migration, "copiedMessages" | "sourceMessages">): number | null {
  if (!m.sourceMessages) return null;
  return Math.min(99, Math.round((m.copiedMessages / m.sourceMessages) * 100));
}

export interface StorageChoice {
  id: StorageProvider;
  name: string;
  storage: "s3" | "sftp";
  /** The address for a region, or null when the person types it. */
  endpointFor: ((region: string) => string) | null;
  regionHint: string;
  defaultRegion: string;
  help: string;
}

export const STORAGE_CHOICES: StorageChoice[] = [
  {
    id: "aws",
    name: "Amazon S3",
    storage: "s3",
    endpointFor: (region) => `s3.${region}.amazonaws.com`,
    regionHint: "For example eu-central-1",
    defaultRegion: "eu-central-1",
    help: "Create a bucket and an access key whose policy allows reading, writing, listing and deleting in that bucket only.",
  },
  {
    id: "b2",
    name: "Backblaze B2",
    storage: "s3",
    endpointFor: (region) => `s3.${region}.backblazeb2.com`,
    regionHint: "The part of the bucket's endpoint after s3., for example us-west-004",
    defaultRegion: "us-west-004",
    help: "Create a private bucket and an application key for that bucket; the key ID is the access key ID.",
  },
  {
    id: "wasabi",
    name: "Wasabi",
    storage: "s3",
    endpointFor: (region) => `s3.${region}.wasabisys.com`,
    regionHint: "For example eu-central-1",
    defaultRegion: "eu-central-1",
    help: "Create a bucket and an access key for a user that may use only that bucket.",
  },
  {
    id: "r2",
    name: "Cloudflare R2",
    storage: "s3",
    endpointFor: null,
    regionHint: "R2 uses auto",
    defaultRegion: "auto",
    help: "Create a bucket and an R2 API token with Object Read and Write for it. The storage address is <account id>.r2.cloudflarestorage.com.",
  },
  {
    id: "minio",
    name: "MinIO",
    storage: "s3",
    endpointFor: null,
    regionHint: "Usually us-east-1",
    defaultRegion: "us-east-1",
    help: "Use the server's address with its port, for example minio.example.com:9000. It must be reachable over HTTPS with a valid certificate.",
  },
  {
    id: "s3",
    name: "Another S3-compatible service",
    storage: "s3",
    endpointFor: null,
    regionHint: "As your provider names it",
    defaultRegion: "us-east-1",
    help: "Use the S3 address your provider gives, without https://.",
  },
  {
    id: "sftp",
    name: "Your own server (SFTP)",
    storage: "sftp",
    endpointFor: null,
    regionHint: "",
    defaultRegion: "",
    help: "Any server you can reach over SSH. Rexo makes a key for it; you add the key to the server once.",
  },
];

export function storageChoice(id: string): StorageChoice {
  return STORAGE_CHOICES.find((c) => c.id === id) ?? (STORAGE_CHOICES[0] as StorageChoice);
}

/** "02:30" from hours and minutes, and back. */
export function formatTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function parseTime(value: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** The command that restores the whole server from these backups, on a fresh install. */
export function restoreCommand(): string {
  return "sudo rexo restore --from-remote";
}

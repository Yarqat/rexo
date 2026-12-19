/**
 * Contract test for "Move mail in" and "Remote backups": the panel's client
 * (src/lib/api/migration-backup.ts) against the real API, with stand-ins
 * for the agents inside the Dovecot and backup containers. Every answer is
 * checked field by field against the panel's types.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import { createMigrationBackupApi } from "../../src/lib/api/migration-backup";
import {
  BACKUP_AGENT_TOKEN,
  FakeBackupAgent,
  FakeMigrationAgent,
  MIGRATION_AGENT_TOKEN,
} from "../../../api/test/integration/fake-agents";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

function browser(stack: Stack) {
  const cookies = new Map<string, string>();
  const jarFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookies.size) headers.set("Cookie", [...cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(input, { ...init, headers, credentials: undefined });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /Expires=Thu, 01 Jan 1970/i.test(line)) cookies.delete(name);
      else cookies.set(name, value);
    }
    return response;
  }) as typeof fetch;
  const http = createHttp({
    baseUrl: stack.apiUrl,
    fetch: jarFetch,
    getCookies: () =>
      [...cookies]
        .filter(([k]) => k !== "rexo_session")
        .map(([k, v]) => `${k}=${v}`)
        .join("; "),
  });
  return { api: createApi(http), mb: createMigrationBackupApi(http) };
}

function expectShape(value: unknown, required: string[], optional: string[] = []): void {
  expect(value).toBeTypeOf("object");
  const keys = Object.keys(value as object);
  for (const key of required) expect(keys, `missing field "${key}"`).toContain(key);
  expect(keys.filter((key) => !required.includes(key) && !optional.includes(key)), "fields the panel's types do not know about").toEqual([]);
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const result = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(ApiError);
  expect((result as ApiError).fromApi).toBe(true);
  return result as ApiError;
}

async function until(check: () => Promise<boolean>, what: string, timeoutMs = 40000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

const MIGRATION = [
  "id", "organizationId", "domainId", "mailboxId", "mailboxAddress", "provider", "host", "port", "tls", "username", "passwordSet",
  "listPrefix", "exclude", "folderMap", "status", "cancelRequested", "finishAfterRun", "runs", "sourceMessages", "copiedMessages",
  "totalCopied", "lastStartedAt", "lastFinishedAt", "lastError", "lastNote", "selfService", "createdBy", "credentialsDeletedAt", "createdAt",
];
const PRESET = ["id", "name", "host", "port", "tls", "usernameHint", "notes", "helpUrl", "exclude", "folderMap"];
const BACKUP_CONFIG = [
  "storage", "provider", "endpoint", "bucket", "prefix", "region", "accessKeyId", "secretAccessKeySet", "secretAccessKeyLast4", "sftpHost",
  "sftpPort", "sftpUser", "sftpPath", "sshPublicKey", "sftpHostKnown", "repositoryAddress", "scheduleEnabled", "scheduleHour",
  "scheduleMinute", "keepDaily", "keepWeekly", "keepMonthly", "connectedAt", "createdAt", "updatedAt",
];
const BACKUP_RUN = [
  "id", "kind", "trigger", "status", "requestedBy", "snapshotId", "filesNew", "bytesAdded", "totalBytes", "mailboxId", "mailboxAddress",
  "restoreFolder", "error", "note", "startedAt", "finishedAt", "createdAt",
];
const SOURCE = { provider: "gmail", host: "imap.gmail.com", port: 993, tls: "imaps" as const, username: "hana@gmail.com", password: "app-password-1" };

describe("move mail in and remote backups, against the real API", () => {
  let stack: Stack;
  let migrationAgent: FakeMigrationAgent;
  let backupAgent: FakeBackupAgent;
  let owner: ReturnType<typeof browser>;
  let mailbox: { id: string; address: string };
  let orgId: string;

  beforeAll(async () => {
    migrationAgent = new FakeMigrationAgent();
    backupAgent = new FakeBackupAgent();
    await Promise.all([migrationAgent.start(), backupAgent.start()]);
    stack = await startStack({
      env: {
        REXO_MIGRATION_AGENT_URL: migrationAgent.url,
        REXO_MIGRATION_AGENT_TOKEN: MIGRATION_AGENT_TOKEN,
        REXO_BACKUP_AGENT_URL: backupAgent.url,
        REXO_BACKUP_AGENT_TOKEN: BACKUP_AGENT_TOKEN,
      },
    });
    owner = browser(stack);
    const setup = await owner.api.setup.bootstrap({
      token: stack.bootstrapToken,
      name: "Olive Owner",
      email: "owner@example.org",
      password: "correct-horse-battery-1",
      organizationName: "Example Org",
    });
    orgId = setup.organization.id;
    const domain = await owner.api.domains.create({ name: "example.org", organizationId: orgId });
    mailbox = await owner.api.mailboxes.create({ domainId: domain.id, localPart: "hana", password: "mailbox-password-1" });
  });
  afterAll(async () => {
    await stack?.stop();
    await Promise.all([migrationAgent?.stop(), backupAgent?.stop()]);
  });

  it("lists the provider presets", async () => {
    const presets = await owner.mb.migrations.providers();
    expect(presets.map((p) => p.id)).toEqual(["gmail", "microsoft", "yahoo", "icloud", "zoho", "other"]);
    for (const preset of presets) {
      expectShape(preset, PRESET);
      for (const m of preset.folderMap) expectShape(m, ["from", "to"]);
    }
  });

  it("tests a connection, creates, runs, lists, changes and finishes a migration", async () => {
    const test = await owner.mb.migrations.test(mailbox.id, SOURCE);
    expectShape(test, ["ok", "message", "folders"]);
    expect(test.ok).toBe(true);
    expectShape(test.folders[0], ["name", "messages"]);

    const created = await owner.mb.migrations.create({ mailboxId: mailbox.id, source: SOURCE, startNow: false });
    expectShape(created, MIGRATION);
    expect(created).toMatchObject({ status: "ready", passwordSet: true, runs: 0, mailboxAddress: "hana@example.org" });

    const started = await owner.mb.migrations.run(created.id);
    expect(started.status).toBe("queued");
    await until(async () => (await owner.mb.migrations.get(created.id)).status === "synced", "the copy to finish");

    const page = await owner.mb.migrations.list({ mailboxId: mailbox.id, status: "synced" });
    expectShape(page, ["items", "total", "page", "pageSize"]);
    expect(page.items.map((m) => m.id)).toEqual([created.id]);

    const updated = await owner.mb.migrations.update(created.id, { password: "new-app-password", exclude: ["Spam"], folderMap: [{ from: "Sent Items", to: "Sent" }] });
    expect(updated).toMatchObject({ exclude: ["Spam"], folderMap: [{ from: "Sent Items", to: "Sent" }] });

    const finished = await owner.mb.migrations.finish(created.id);
    expect(finished).toMatchObject({ status: "finished", passwordSet: false });
    const refused = await failure(owner.mb.migrations.run(created.id));
    expect(refused.status).toBe(409);
    expect(refused.code).toBe("migration_finished");
    expect(await owner.mb.migrations.remove(created.id)).toEqual({ ok: true });
  });

  it("checks a CSV file without creating anything", async () => {
    const result = await owner.mb.migrations.bulk({ csv: "hana@example.org,hana@example.net,pw\nnobody@example.org,x,y\n", provider: "other", host: "mail.example.net", dryRun: true });
    expectShape(result, ["dryRun", "created", "rows"]);
    expect(result).toMatchObject({ dryRun: true, created: 0 });
    expectShape(result.rows[0], ["line", "mailbox", "username", "ok", "error", "migrationId"]);
    expect(result.rows.map((r) => r.ok)).toEqual([true, false]);
  });

  it("reads and changes the webmail setting", async () => {
    const settings = await owner.mb.migrations.settings();
    expectShape(settings[0], ["organizationId", "organizationName", "allowSelfService"]);
    expect(await owner.mb.migrations.updateSettings(orgId, true)).toEqual({ organizationId: orgId, organizationName: "Example Org", allowSelfService: true });
  });

  it("sets up remote backups, shows the password once, backs up and restores a mailbox", async () => {
    const empty = await owner.mb.backups.overview();
    expectShape(empty, ["available", "config", "lastSuccessAt", "lastBackup", "running", "nextRunAt", "warning"]);
    expect(empty.config).toBeNull();

    const saved = await owner.mb.backups.save({
      storage: "s3",
      provider: "b2",
      endpoint: "s3.us-west-004.backblazeb2.com",
      bucket: "rexo-backups",
      region: "us-west-004",
      accessKeyId: "0041234",
      secretAccessKey: "b2-application-key-abcd",
    });
    expectShape(saved, ["config", "repositoryPassword"]);
    expectShape(saved.config, BACKUP_CONFIG);
    expect(saved.repositoryPassword).toMatch(/\S{40,}/);
    expect(saved.config.secretAccessKeyLast4).toBe("abcd");

    await until(async () => (await owner.mb.backups.overview()).config?.connectedAt !== null, "the connection test");
    const run = await owner.mb.backups.run();
    expectShape(run, BACKUP_RUN);
    await until(async () => (await owner.mb.backups.overview()).lastSuccessAt !== null, "the backup");
    const runs = await owner.mb.backups.runs({ pageSize: 10 });
    expectShape(runs, ["items", "total", "page", "pageSize"]);
    for (const item of runs.items) expectShape(item, BACKUP_RUN);

    const snapshots = await owner.mb.backups.snapshots();
    expectShape(snapshots, ["items"]);
    expectShape(snapshots.items[0], ["id", "shortId", "time", "totalBytes"]);

    const restore = await owner.mb.backups.restoreMailbox(snapshots.items[0]?.id ?? "", mailbox.id);
    expect(restore).toMatchObject({ kind: "restore_mailbox", mailboxAddress: "hana@example.org" });
    const bad = await failure(owner.mb.backups.save({ storage: "s3", provider: "aws", endpoint: "http://x", bucket: "B", accessKeyId: "" }));
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.fields)).toEqual(expect.arrayContaining(["endpoint", "bucket", "accessKeyId"]));
  });
});

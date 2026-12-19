/**
 * Contract test for Updates: the panel's client (src/lib/api/system.ts)
 * against the real API, with a stand-in for GitHub and temporary folders
 * standing in for the installer's run folder. Every answer is checked field
 * by field against the panel's types.
 */
import { mkdtemp, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

const PASSWORD = "correct-horse-battery-1";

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
  return createApi(
    createHttp({
      baseUrl: stack.apiUrl,
      fetch: jarFetch,
      getCookies: () =>
        [...cookies]
          .filter(([k]) => k !== "rexo_session")
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
    }),
  );
}

function expectShape(value: unknown, required: string[]): void {
  expect(value).toBeTypeOf("object");
  const keys = Object.keys(value as object);
  for (const key of required) expect(keys, `missing field "${key}"`).toContain(key);
  expect(keys.filter((key) => !required.includes(key)), "fields the panel's types do not know about").toEqual([]);
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const result = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(ApiError);
  return result as ApiError;
}

const VERSION = [
  "installed",
  "installedCommit",
  "installedRef",
  "installedSigned",
  "channel",
  "latest",
  "latestVersion",
  "latestCommit",
  "updateAvailable",
  "newChanges",
  "releaseName",
  "releaseUrl",
  "publishedAt",
  "checkedAt",
  "checkError",
  "automaticCheck",
  "checksOffOnServer",
  "nextCheckAt",
  "oneClickAvailable",
  "oneClickReason",
  "oneClickMode",
];
const SHA = "3f2a9c1".padEnd(40, "0");
const STATUS = ["state", "from", "to", "startedAt", "finishedAt", "message", "requestedAt", "requestedBy", "installed", "log"];

describe("updates", () => {
  let stack: Stack;
  let github: Server;
  let hostDir: string;
  let requestDir: string;
  let owner: ReturnType<typeof browser>;

  beforeAll(async () => {
    github = createServer((req, res) => {
      res.writeHead(req.url === "/repos/Yarqat/rexo/releases/latest" ? 200 : 404, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ tag_name: "v1.3.0", name: "Rexo v1.3.0", html_url: "https://github.com/Yarqat/rexo/releases/tag/v1.3.0", published_at: "2026-12-18T09:00:00Z" }),
      );
    });
    await new Promise<void>((resolve) => github.listen(0, "127.0.0.1", resolve));
    hostDir = await mkdtemp(path.join(tmpdir(), "rexo-contract-host-"));
    requestDir = await mkdtemp(path.join(tmpdir(), "rexo-contract-request-"));
    await writeFile(
      path.join(hostDir, "version.json"),
      JSON.stringify({ version: "1.2.0", commit: SHA, ref: "v1.2.0", source: "release", signed: true, branch: "main", repository: "Yarqat/rexo", updater: "systemd" }),
    );
    stack = await startStack({
      env: {
        REXO_UPDATE_CHECK: "on",
        REXO_UPDATE_CHECK_URL: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
        REXO_HOST_DIR: hostDir,
        REXO_HOST_REQUEST_DIR: requestDir,
      },
    });
    owner = browser(stack);
    // The setup page's box, ticked: rexo.email is a closed port here, and setup must not mind.
    await owner.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: PASSWORD, organizationName: "Example Org", releaseNews: true });
  });

  afterAll(async () => {
    await stack?.stop();
    await new Promise((resolve) => github?.close(resolve));
    await rm(hostDir, { recursive: true, force: true });
    await rm(requestDir, { recursive: true, force: true });
  });

  it("reads the installed and the newest version", async () => {
    let version = await owner.system.version();
    for (let i = 0; i < 100 && !version.checkedAt; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      version = await owner.system.version();
    }
    expectShape(version, VERSION);
    expect(version).toMatchObject({
      installed: "1.2.0",
      installedCommit: { full: SHA, short: "3f2a9c1" },
      latest: "v1.3.0",
      latestVersion: "1.3.0",
      latestCommit: null,
      updateAvailable: true,
      channel: "release",
      oneClickAvailable: true,
      oneClickMode: "systemd",
    });
    expectShape(version.installedCommit, ["full", "short"]);
    expect(typeof version.checkedAt).toBe("string");
    expect(typeof version.nextCheckAt).toBe("string");
  });

  it("says nothing is newer once the latest release is installed", async () => {
    const file = path.join(hostDir, "version.json");
    await writeFile(file, JSON.stringify({ version: "1.3.0", commit: SHA, ref: "v1.3.0", source: "release", signed: true, branch: "main", repository: "Yarqat/rexo", updater: "systemd" }));
    const version = await owner.system.version();
    expectShape(version, VERSION);
    expect(version).toMatchObject({ installed: "1.3.0", latestVersion: "1.3.0", updateAvailable: false });
    await writeFile(file, JSON.stringify({ version: "1.2.0", commit: SHA, ref: "v1.2.0", source: "release", signed: true, branch: "main", repository: "Yarqat/rexo", updater: "systemd" }));
  });

  it("reads and retries the release news sign-up", async () => {
    let news = await owner.system.news();
    for (let i = 0; i < 100 && !news.status; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      news = await owner.system.news();
    }
    expectShape(news, ["email", "at", "status"]);
    expect(news).toMatchObject({ email: "owner@example.org", status: "failed" });
    const again = await owner.system.signUpForNews();
    expectShape(again, ["email", "at", "status"]);
    expect(again.status).toBe("failed");
  });

  it("refuses Check now within a minute, and saves the automatic check", async () => {
    const error = await failure(owner.system.checkNow());
    expect(error.status).toBe(429);
    const off = await owner.system.saveSettings(false);
    expectShape(off, VERSION);
    expect(off.automaticCheck).toBe(false);
    expect(off.nextCheckAt).toBeNull();
    expect((await owner.system.saveSettings(true)).automaticCheck).toBe(true);
  });

  it("starts an update with the password and follows its status", async () => {
    const idle = await owner.system.updateStatus();
    expectShape(idle, STATUS);
    expect(idle.state).toBe("idle");

    const wrong = await failure(owner.system.startUpdate("not-my-password"));
    expect(wrong.status).toBe(400);
    expect(wrong.fields.currentPassword).toBeTruthy();

    const started = await owner.system.startUpdate(PASSWORD);
    expectShape(started, STATUS);
    expect(started).toMatchObject({ state: "requested", requestedBy: "owner@example.org", installed: "1.2.0" });
    expect(await readdir(requestDir)).toEqual(["update-request"]);
    expect((await failure(owner.system.startUpdate(PASSWORD))).code).toBe("update_running");

    await unlink(path.join(requestDir, "update-request"));
    const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    await writeFile(path.join(hostDir, "update-status.json"), JSON.stringify({ state: "succeeded", from: "v1.2.0", to: "v1.3.0", startedAt: now, finishedAt: now, message: "Rexo is updated to v1.3.0 and healthy." }));
    await writeFile(path.join(hostDir, "update.log"), "Backing up the database\nRexo is updated\n");
    const done = await owner.system.updateStatus();
    expectShape(done, STATUS);
    expect(done).toMatchObject({ state: "succeeded", to: "v1.3.0", log: ["Backing up the database", "Rexo is updated"] });
  });
});

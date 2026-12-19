/**
 * Contract test for the "Finish setting up" page: the panel's client
 * (src/lib/api/system.ts) against the real API, with a temporary folder
 * standing in for the installer's run folder and a local stand-in for the
 * mail server the port 25 test greets. Every answer is checked field by
 * field against the panel's types, and the page's helpers are run on the
 * real answers.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import type { SetupChecklist, SetupItem } from "../../src/lib/api/system";
import { helpFor, linksFor, pillFor, progressText, showOnDashboard } from "../../src/lib/setup-checklist";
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

const CHECKLIST = ["hostname", "ipv4", "ipv6", "report", "items", "notes", "done", "total", "checkedAt", "checking", "recheckAfter", "hidden", "hiddenAt", "domain", "mailbox", "testEmail"];
const ITEM = ["id", "status", "title", "detail", "fix", "facts", "records", "ports", "commands", "source", "checking"];

function expectChecklist(checklist: SetupChecklist): void {
  expectShape(checklist, CHECKLIST);
  expectShape(checklist.report, ["state", "problem", "generatedAt", "rexoVersion"]);
  expectShape(checklist.testEmail, ["source", "at", "from", "to", "status", "detail"]);
  for (const item of [...checklist.items, ...checklist.notes]) {
    expectShape(item, ITEM);
    expect(["ok", "warn", "todo", "unknown"]).toContain(item.status);
    for (const fact of item.facts) expectShape(fact, ["label", "value", "ok"]);
    for (const record of item.records) expectShape(record, ["type", "name", "value"]);
  }
  if (checklist.domain) expectShape(checklist.domain, ["id", "name", "displayName", "verified", "dnsOk", "failing", "dnsCheckedAt"]);
  if (checklist.mailbox) expectShape(checklist.mailbox, ["id", "address"]);
}

const byId = (checklist: SetupChecklist, id: SetupItem["id"]) => checklist.items.find((i) => i.id === id) as SetupItem;

describe("setup checklist", () => {
  let stack: Stack;
  let hostDir: string;
  let smtp: Server;
  let owner: ReturnType<typeof browser>;

  async function settled(): Promise<SetupChecklist> {
    for (let i = 0; i < 100; i += 1) {
      const checklist = await owner.system.setupChecklist();
      if (!checklist.checking && checklist.checkedAt) return checklist;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The live checks did not finish.");
  }

  beforeAll(async () => {
    hostDir = await mkdtemp(path.join(tmpdir(), "rexo-contract-setup-"));
    smtp = createServer((socket) => {
      socket.write("220 mx.test ESMTP\r\n");
      socket.on("data", () => socket.end());
    });
    await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
    stack = await startStack({
      env: { REXO_HOST_DIR: hostDir, REXO_SETUP_SMTP_PROBE: `127.0.0.1:${(smtp.address() as AddressInfo).port}` },
    });
    owner = browser(stack);
    await owner.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: PASSWORD, organizationName: "Example Org", releaseNews: false });
  });

  afterAll(async () => {
    await stack?.stop();
    await new Promise((resolve) => smtp?.close(resolve));
    await rm(hostDir, { recursive: true, force: true });
  });

  it("works without an install report, on the live checks alone", async () => {
    const first = await owner.system.setupChecklist();
    expectChecklist(first);
    expect(first.report.state).toBe("missing");
    const checklist = await settled();
    expectChecklist(checklist);
    expect(checklist).toMatchObject({ hostname: stack.hostname, ipv4: stack.publicIp, total: 8, hidden: false, domain: null, mailbox: null });
    expect(checklist.items.map((i) => i.id)).toEqual(["hostname", "reverse_dns", "firewall", "port25_out", "certificate", "domain", "mailbox", "test_email"]);
    const hostname = byId(checklist, "hostname");
    expect(hostname.status).toBe("warn");
    expect(hostname.records).toEqual([{ type: "A", name: stack.hostname, value: stack.publicIp }]);
    expect(pillFor(hostname).label).toBe("Needs attention");
    expect(helpFor(hostname)).toMatch(/#dns-not-pointing$/);
    expect(byId(checklist, "port25_out").status).toBe("ok");
    // Caddy is a closed port here: the certificate could not be checked.
    expect(byId(checklist, "certificate").status).toBe("unknown");
    expect(byId(checklist, "firewall")).toMatchObject({ status: "unknown", ports: [25, 80, 443, 465, 587, 993, 4190] });
    expect(linksFor(byId(checklist, "domain"), checklist)[0]?.href).toBe("/domains/new");
    expect(showOnDashboard(checklist)).toBe(true);
  });

  it("reads the installer's report and refuses a second re-check within 30 seconds", async () => {
    await writeFile(
      path.join(hostDir, "install-report.json"),
      JSON.stringify({
        version: 1,
        generatedAt: new Date().toISOString(),
        rexoVersion: "v1.2.0",
        hostname: stack.hostname,
        ipv4: stack.publicIp,
        ipv6: null,
        checks: [
          { id: "firewall", status: "warn", title: "A host firewall is active (ufw).", detail: "", fix: "Run these yourself.", ports: [25, 80, 443], commands: ["ufw allow 25/tcp", "ufw allow 80/tcp", "ufw allow 443/tcp"] },
          { id: "time_sync", status: "ok", title: "The clock is in sync.", detail: "", fix: "" },
          { id: "memory", status: "warn", title: "There is 1.9 GB of memory and no swap.", detail: "", fix: "Add 2 GB of swap." },
        ],
      }),
    );
    stack.dns.a.set(stack.hostname, [stack.publicIp]);
    stack.dns.setPtr(stack.publicIp, [stack.hostname]);
    const first = await owner.system.recheckSetup().catch((error: unknown) => error);
    // The first run above may be less than 30 seconds old.
    const checklist = first instanceof ApiError ? null : (first as SetupChecklist);
    if (checklist) expectChecklist(checklist);
    const refused = await failure(owner.system.recheckSetup());
    expect(refused.status).toBe(429);
    expect(refused.message).toMatch(/30 seconds/);

    const read = await owner.system.setupChecklist();
    expectChecklist(read);
    expect(read.report).toMatchObject({ state: "ok", rexoVersion: "v1.2.0", problem: null });
    expect(byId(read, "firewall")).toMatchObject({ status: "warn", source: "report", commands: ["ufw allow 25/tcp", "ufw allow 80/tcp", "ufw allow 443/tcp"] });
    expect(read.notes.map((n) => `${n.id}:${n.status}`)).toEqual(["time_sync:ok", "memory:warn"]);
  });

  it("follows the first domain and mailbox, and links to webmail", async () => {
    const orgId = (await owner.organizations.list()).items[0]?.id ?? "";
    const domain = await owner.domains.create({ organizationId: orgId, name: "example.org" });
    const mailbox = await owner.mailboxes.create({ domainId: domain.id, localPart: "hana", password: "hana-password-123" });
    const checklist = await owner.system.setupChecklist();
    expectChecklist(checklist);
    expect(checklist.domain).toMatchObject({ id: domain.id, name: "example.org", verified: true });
    expect(checklist.mailbox).toEqual({ id: mailbox.id, address: "hana@example.org" });
    expect(byId(checklist, "mailbox").status).toBe("ok");
    expect(linksFor(byId(checklist, "mailbox"), checklist)).toEqual([{ label: "Open webmail", href: "/login#address=hana%40example.org", external: true, primary: false }]);
    expect(byId(checklist, "test_email").status).toBe("todo");
  });

  it("notes a test message, hides and shows the checklist", async () => {
    const noted = await owner.system.recordTestEmail();
    expectChecklist(noted);
    expect(noted.testEmail).toMatchObject({ source: "owner" });
    expect(byId(noted, "test_email").status).toBe("ok");
    expect(progressText(noted)).toMatch(/^\d of 8 done$/);

    const hidden = await owner.system.setSetupHidden(true);
    expectChecklist(hidden);
    expect(hidden.hidden).toBe(true);
    expect(typeof hidden.hiddenAt).toBe("string");
    expect(showOnDashboard(hidden)).toBe(false);
    expect((await owner.system.setSetupHidden(false)).hidden).toBe(false);
  });

  it("is for the server owner only", async () => {
    const orgId = (await owner.organizations.list()).items[0]?.id ?? "";
    await owner.admins.create({ name: "Priya Org", email: "priya@example.net", password: "another-good-password-2", roles: [{ role: "org_admin", organizationId: orgId }] });
    const priya = browser(stack);
    await priya.auth.login({ email: "priya@example.net", password: "another-good-password-2" });
    expect((await failure(priya.system.setupChecklist())).status).toBe(403);
    expect((await failure(priya.system.recheckSetup())).status).toBe(403);
    expect((await failure(priya.system.setSetupHidden(true))).status).toBe(403);
    expect((await failure(priya.system.recordTestEmail())).status).toBe(403);
  });
});

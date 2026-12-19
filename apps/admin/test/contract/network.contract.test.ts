/**
 * Contract test for Server -> IP addresses (multi-ip): the panel's client
 * (src/lib/api/network.ts) against the real API, with temporary folders
 * standing in for the installer's run folder. Every answer is checked field
 * by field against the panel's types.
 */
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

const PASSWORD = "correct-horse-battery-1";
const TWO = "198.51.100.7";
const THREE = "198.51.100.8";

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

const OVERVIEW = ["hostname", "ips", "detected", "detectedAt", "pools", "organizations", "domains", "campaigns", "apply", "serverRelay"];
const SERVER_IP = [
  "id",
  "address",
  "family",
  "label",
  "heloName",
  "enabled",
  "acceptIncoming",
  "purpose",
  "isDefault",
  "primary",
  "presentOnHost",
  "live",
  "liveMessage",
  "usage",
  "sentLast24h",
  "isNew",
  "health",
  "createdAt",
];
const HEALTH = ["checkedAt", "ptr", "helo", "spf", "spfDomains", "blocklist", "blocklists"];
const CHECK = ["status", "summary", "fix"];
const BLOCKLIST = ["id", "name", "zone", "verdict", "detail", "lookupUrl"];
const SPF_DOMAIN = ["domain", "via", "status", "found", "suggested"];
const DETECTED = ["address", "family", "interface", "primary", "configured"];
const POOL = ["id", "name", "rotate", "ipIds", "campaigns"];
const ASSIGNMENT = ["id", "name", "organizationId", "ipId", "effectiveAddress", "effectiveFrom"];
const CAMPAIGN_ROW = ["id", "name", "status", "organizationId", "poolId"];
const APPLY = ["state", "kind", "startedAt", "finishedAt", "message", "changesWaiting", "available", "mode", "log"];
const SENDS_FROM = ["ipId", "effectiveAddress", "effectiveFrom", "relay"];
const CAMPAIGN_POOL = ["poolId", "pools", "effectiveAddress", "effectiveFrom"];

describe("IP addresses", () => {
  let stack: Stack;
  let hostDir: string;
  let requestDir: string;
  let owner: ReturnType<typeof browser>;
  let orgId: string;
  let domainId: string;
  let twoId: string;
  let threeId: string;

  beforeAll(async () => {
    hostDir = await mkdtemp(path.join(tmpdir(), "rexo-contract-net-host-"));
    requestDir = await mkdtemp(path.join(tmpdir(), "rexo-contract-net-request-"));
    await writeFile(path.join(hostDir, "version.json"), JSON.stringify({ version: "v1.2.0", source: "release", signed: true, updater: "systemd" }));
    stack = await startStack({ env: { REXO_HOST_DIR: hostDir, REXO_HOST_REQUEST_DIR: requestDir } });
    await writeFile(
      path.join(hostDir, "ips.json"),
      JSON.stringify({
        version: 1,
        detectedAt: "2026-12-19T10:00:00Z",
        primary: stack.publicIp,
        addresses: [stack.publicIp, TWO, THREE].map((address) => ({ address, family: 4, interface: "eth0", primary: address === stack.publicIp })),
      }),
    );
    owner = browser(stack);
    const setup = await owner.setup.bootstrap({ token: stack.bootstrapToken, name: "Olive Owner", email: "owner@example.org", password: PASSWORD, organizationName: "Example Org" });
    orgId = setup.organization.id;
    const domain = await owner.domains.create({ name: "example.org", organizationId: orgId });
    stack.dns.setTxt(domain.verification.name, [domain.verification.value]);
    expect((await owner.domains.verify(domain.id)).verified).toBe(true);
    domainId = domain.id;
  });

  afterAll(async () => {
    await stack?.stop();
    await rm(hostDir, { recursive: true, force: true });
    await rm(requestDir, { recursive: true, force: true });
  });

  it("shows the main address, what the host found and the apply status", async () => {
    const overview = await owner.network.overview();
    expectShape(overview, OVERVIEW);
    expect(overview.ips).toHaveLength(1);
    const main = overview.ips[0]!;
    expectShape(main, SERVER_IP);
    expectShape(main.usage, ["domains", "organizations", "pools"]);
    expectShape(main.health, HEALTH);
    for (const key of ["ptr", "helo", "spf", "blocklist"] as const) expectShape(main.health[key], CHECK);
    expect(main).toMatchObject({ address: stack.publicIp, primary: true, isDefault: true, heloName: stack.hostname });
    for (const d of overview.detected) expectShape(d, DETECTED);
    expectShape(overview.apply, APPLY);
    expect(overview.apply).toMatchObject({ state: "idle", available: true, mode: "systemd", changesWaiting: false });
    for (const row of overview.organizations) expectShape(row, ASSIGNMENT);
    for (const row of overview.domains) expectShape(row, ASSIGNMENT);
  });

  it("adds addresses and refuses what cannot work", async () => {
    const two = await owner.network.createIp({ address: TWO, label: "Second", heloName: "mail2.example.org" });
    expectShape(two, SERVER_IP);
    twoId = two.id;
    const three = await owner.network.createIp({ address: THREE, label: "News", heloName: "news-out.example.org", purpose: "campaigns", acceptIncoming: false });
    threeId = three.id;
    expect((await failure(owner.network.createIp({ address: "10.0.0.5", heloName: "x.example.org" }))).status).toBe(400);
    expect((await failure(owner.network.createIp({ address: "198.51.100.99", heloName: "x.example.org" }))).message).toContain("not found on this server");
    const helo = await failure(owner.network.createIp({ address: "198.51.100.9" }));
    expect(helo.status).toBe(400);
    const edited = await owner.network.updateIp(twoId, { label: "Renamed" });
    expect(edited.label).toBe("Renamed");
  });

  it("runs the health checks", async () => {
    stack.dns.setPtr(TWO, ["mail2.example.org"]);
    const health = await owner.network.check(twoId);
    expectShape(health, HEALTH);
    for (const b of health.blocklists) expectShape(b, BLOCKLIST);
    for (const d of health.spfDomains) expectShape(d, SPF_DOMAIN);
    expect(health.ptr.status).toBe("ok");
    expect(health.helo.status).toBe("warn");
  });

  it("manages pools and assignments", async () => {
    const pool = await owner.network.createPool({ name: "Newsletters", rotate: true, ipIds: [threeId] });
    expectShape(pool, POOL);
    expect((await failure(owner.network.createPool({ name: "Bad", ipIds: [twoId] }))).status).toBe(400);
    expect((await failure(owner.network.updateIp(threeId, { enabled: false }))).code).toBe("pool_empty");
    const updated = await owner.network.updatePool(pool.id, { name: "Newsletters", rotate: false, ipIds: [threeId] });
    expect(updated.rotate).toBe(false);

    const org = await owner.network.assignOrganization(orgId, twoId);
    expectShape(org, SENDS_FROM);
    expect(org).toMatchObject({ effectiveAddress: TWO, effectiveFrom: "organization" });
    const domain = await owner.network.domain(domainId);
    expectShape(domain, SENDS_FROM);
    expect(domain.effectiveFrom).toBe("organization");
    expect((await owner.network.assignDomain(domainId, null)).ipId).toBeNull();
    const options = await owner.network.options();
    expect(options.ips.map((ip) => ip.address)).toEqual([stack.publicIp, TWO]);
    for (const ip of options.ips) expectShape(ip, ["id", "address", "label", "isDefault"]);

    // A campaign's pool.
    const sending = await owner.campaigns.sendingDomains.create({ parentDomainId: domainId, name: "news" });
    const list = await owner.campaigns.lists.create({ name: "Newsletter", sendingDomainId: sending.id, fromName: "News", fromLocalPart: "news", postalAddress: "1 Example Street" });
    const campaign = await owner.campaigns.campaigns.create({ name: "May news", listId: list.id, sendingDomainId: sending.id, fromLocalPart: "news", subject: "Hi", html: "<p>Hi</p>" });
    const before = await owner.network.campaign(campaign.id);
    expectShape(before, CAMPAIGN_POOL);
    expect(before).toMatchObject({ poolId: null, effectiveAddress: TWO, effectiveFrom: "organization" });
    const after = await owner.network.assignCampaign(campaign.id, pool.id);
    expect(after).toMatchObject({ poolId: pool.id, effectiveFrom: "pool" });
    const overview = await owner.network.overview();
    for (const row of overview.campaigns) expectShape(row, CAMPAIGN_ROW);
    expect(overview.campaigns.find((c) => c.id === campaign.id)?.poolId).toBe(pool.id);
    expect(overview.pools[0]?.campaigns).toBe(1);
  });

  it("asks the host to apply, and shows how it went", async () => {
    const requested = await owner.network.apply();
    expectShape(requested, APPLY);
    expect(requested.state).toBe("requested");
    expect(await readdir(requestDir)).toEqual(["network-apply"]);
    expect((await failure(owner.network.apply())).code).toBe("apply_running");
    await rm(path.join(requestDir, "network-apply"));
    await writeFile(
      path.join(hostDir, "network-status.json"),
      JSON.stringify({ kind: "apply", state: "failed", startedAt: "2026-12-19T10:00:00Z", finishedAt: "2026-12-19T10:00:20Z", message: "This server does not have 198.51.100.8.", applied: [], transports: [] }),
    );
    const status = await owner.network.applyStatus();
    expect(status).toMatchObject({ state: "failed", changesWaiting: true, message: "This server does not have 198.51.100.8." });
    const detect = await owner.network.detect();
    expect(detect.kind).toBe("detect");
    expect(await readdir(requestDir)).toEqual(["network-detect"]);
  });

  it("removes a pool and an address", async () => {
    const overview = await owner.network.overview();
    await owner.network.removePool(overview.pools[0]!.id);
    await owner.network.removeIp(threeId);
    expect((await owner.network.overview()).ips.map((ip) => ip.address)).toEqual([stack.publicIp, TWO]);
  });
});

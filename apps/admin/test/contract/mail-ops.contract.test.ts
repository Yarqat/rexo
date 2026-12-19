/**
 * Contract test for the mail-ops screens: the panel's real API client
 * against the real API (outbound relay, MTA-STS, DMARC and TLS reports,
 * spam handling and held mail). Postfix is not running here, so the
 * mail-ops agent is unreachable: settings are stored and reported as not
 * yet applied, and anything that needs Postfix answers 502.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Api } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import type { Domain } from "../../src/lib/api/types";
import { startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

function browser(stack: Stack): Api {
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

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const result = await promise.then(
    (value) => ({ resolved: value }),
    (error: unknown) => error,
  );
  expect(result, "expected the call to be refused").toBeInstanceOf(ApiError);
  const error = result as ApiError;
  expect(error.fromApi).toBe(true);
  expect(error.message).toMatch(/\S/);
  return error;
}

function expectShape(value: unknown, required: string[]): void {
  expect(value).toBeTypeOf("object");
  const keys = Object.keys(value as object);
  for (const key of required) expect(keys, `missing field "${key}"`).toContain(key);
  expect(keys.filter((key) => !required.includes(key)), "fields the panel's types do not know about").toEqual([]);
}

const RELAY = ["id", "scope", "domainId", "domainName", "host", "port", "tlsMode", "username", "passwordSet", "passwordHint", "enabled", "lastTest", "updatedAt"];
const OWNER = { name: "Olive Owner", email: "owner@example.org", password: "correct-horse-battery-1" };
const DEE = { email: "dee@example.net", password: "yet-another-password-3" };

describe("mail-ops screens against the real API", () => {
  let stack: Stack;
  let owner: Api;
  let dee: Api;
  let domain: Domain;

  beforeAll(async () => {
    stack = await startStack();
    owner = browser(stack);
    await owner.setup.bootstrap({ token: stack.bootstrapToken, ...OWNER, organizationName: "Example Org" });
    domain = await owner.domains.create({ name: "example.org" });
    stack.dns.setTxt(domain.verification.name, [domain.verification.value]);
    expect((await owner.domains.verify(domain.id)).verified).toBe(true);
    await owner.admins.create({ email: DEE.email, name: "Dee", password: DEE.password, roles: [{ role: "domain_admin", domainId: domain.id }] });
    dee = browser(stack);
    await dee.auth.login(DEE);
  });

  afterAll(async () => {
    await stack?.stop();
  });

  describe("outbound relay", () => {
    it("starts with no relay, and stores one with its password hidden", async () => {
      const empty = await owner.relay.overview();
      expectShape(empty, ["server", "domains", "sync"]);
      expectShape(empty.sync, ["applied", "checkedAt", "message"]);
      expect(empty).toMatchObject({ server: null, domains: [] });

      const saved = await owner.relay.save({ host: "203.0.113.10", port: 587, tlsMode: "starttls", username: "apikey", password: "secret-1234" });
      expectShape(saved, RELAY);
      expect(saved).toMatchObject({ scope: "server", domainId: null, host: "203.0.113.10", port: 587, username: "apikey", passwordSet: true, passwordHint: "1234", enabled: true, lastTest: null });

      // Saved, but Postfix cannot be reached here, so it is not applied yet and the panel says why.
      const after = await owner.relay.overview();
      expect(after.server?.id).toBe(saved.id);
      expect(after.sync.applied).toBe(false);
      expect(after.sync.message).toMatch(/\S/);

      // Leaving the password out keeps it.
      const moved = await owner.relay.save({ host: "203.0.113.10", port: 465, tlsMode: "tls" });
      expect(moved).toMatchObject({ port: 465, tlsMode: "tls", passwordSet: true, username: "apikey" });
      const cleared = await owner.relay.save({ host: "203.0.113.10", port: 465, tlsMode: "tls", clearCredentials: true });
      expect(cleared).toMatchObject({ passwordSet: false, passwordHint: null, username: null });
    });

    it("refuses a host inside the server's own networks against the host field", async () => {
      const refused = await failure(owner.relay.save({ host: "localhost", port: 25, tlsMode: "starttls" }));
      expect(refused.status).toBe(400);
      expect(refused.fields.host).toMatch(/\S/);
      const halfSignIn = await failure(owner.relay.save({ host: "203.0.113.10", port: 587, tlsMode: "starttls", username: "only-a-name" }));
      expect(halfSignIn.fields.password).toMatch(/\S/);
    });

    it("says the mail server cannot be reached when a test is asked for", async () => {
      const error = await failure(owner.relay.test({ to: "someone@example.com" }));
      expect(error.status).toBe(502);
      expect(error.code).toBe("mailops_unavailable");
    });

    it("keeps the server-wide relay for the owner only", async () => {
      expect((await failure(dee.relay.overview())).status).toBe(403);
      expect((await failure(dee.relay.save({ host: "203.0.113.11", port: 587, tlsMode: "starttls" }))).status).toBe(403);
    });

    it("stores a domain's own relay, which a domain administrator can see but not change", async () => {
      const before = await owner.domainMailOps.relay(domain.id);
      expectShape(before, ["relay", "server"]);
      expect(before).toEqual({ relay: null, server: { host: "203.0.113.10", port: 465 } });

      const relay = await owner.domainMailOps.saveRelay(domain.id, { host: "203.0.113.20", port: 587, tlsMode: "starttls" });
      expectShape(relay, RELAY);
      expect(relay).toMatchObject({ scope: "domain", domainId: domain.id, domainName: "example.org", passwordSet: false });

      expect((await dee.domainMailOps.relay(domain.id)).relay?.host).toBe("203.0.113.20");
      expect((await failure(dee.domainMailOps.saveRelay(domain.id, { host: "203.0.113.21", port: 587, tlsMode: "starttls" }))).status).toBe(403);
      expect((await failure(dee.domainMailOps.removeRelay(domain.id))).status).toBe(403);
      expect((await failure(dee.domainMailOps.testRelay(domain.id, { to: "someone@example.com" }))).status).toBe(403);

      const overview = await owner.relay.overview();
      expect(overview.domains.map((r) => [r.domainName, r.host])).toEqual([["example.org", "203.0.113.20"]]);

      expect(await owner.domainMailOps.removeRelay(domain.id)).toEqual({ ok: true });
      expect((await failure(owner.domainMailOps.removeRelay(domain.id))).status).toBe(404);
      expect(await owner.relay.remove()).toEqual({ ok: true });
      expect((await owner.relay.overview()).server).toBeNull();
    });
  });

  describe("MTA-STS", () => {
    it("is off at first, with the records it would need", async () => {
      const sts = await owner.domainMailOps.mtaSts(domain.id);
      expectShape(sts, ["domainId", "mode", "extraMx", "policy", "policyUrl", "policyId", "maxAgeSeconds", "records", "domainVerified", "updatedAt"]);
      expect(sts).toMatchObject({ mode: "off", extraMx: [], policy: null, policyId: null, maxAgeSeconds: null, domainVerified: true, updatedAt: null });
      expect(sts.policyUrl).toBe("https://mta-sts.example.org/.well-known/mta-sts.txt");
      expectShape(sts.records, ["txt", "host", "tlsRpt"]);
      expect(sts.records.host).toEqual({ name: "mta-sts.example.org", type: "CNAME", value: stack.hostname });
      expect(sts.records.tlsRpt).toEqual({ name: "_smtp._tls.example.org", type: "TXT", value: "v=TLSRPTv1; rua=mailto:tls-reports@example.org" });
      const dns = await owner.domains.dns(domain.id);
      expect(dns.records.map((r) => r.type)).not.toContain("MTA-STS");
    });

    it("switches to testing, serves a policy with this server, and asks for the two MTA-STS records", async () => {
      const sts = await owner.domainMailOps.saveMtaSts(domain.id, { mode: "testing", extraMx: ["MX2.example.net"] });
      expect(sts.mode).toBe("testing");
      expect(sts.extraMx).toEqual(["mx2.example.net"]);
      expect(sts.policy).toContain("mode: testing");
      expect(sts.policy).toContain(`mx: ${stack.hostname}`);
      expect(sts.policy).toContain("mx: mx2.example.net");
      expect(sts.policyId).toMatch(/^[0-9a-f]{20}$/);
      expect(sts.records.txt).toEqual({ name: "_mta-sts.example.org", type: "TXT", value: `v=STSv1; id=${sts.policyId}` });

      const dns = await owner.domains.dns(domain.id);
      const byType = Object.fromEntries(dns.records.map((r) => [r.type, r]));
      expect(byType["MTA-STS"]).toMatchObject({ recordType: "TXT", name: "_mta-sts.example.org", expected: `v=STSv1; id=${sts.policyId}`, status: "missing" });
      expect(byType["MTA-STS host"]).toMatchObject({ recordType: "CNAME", name: "mta-sts.example.org", expected: stack.hostname, status: "missing" });

      // A new policy means a new id.
      const enforced = await owner.domainMailOps.saveMtaSts(domain.id, { mode: "enforce", extraMx: [] });
      expect(enforced.policyId).not.toBe(sts.policyId);
      expect(enforced.maxAgeSeconds).toBeGreaterThan(sts.maxAgeSeconds ?? 0);
    });

    it("refuses a bad host and a domain administrator's change", async () => {
      const bad = await failure(owner.domainMailOps.saveMtaSts(domain.id, { mode: "testing", extraMx: ["not a host"] }));
      expect(bad.status).toBe(400);
      expect(Object.keys(bad.fields).join(" ")).toMatch(/extraMx/);
      expect((await dee.domainMailOps.mtaSts(domain.id)).mode).toBe("enforce");
      expect((await failure(dee.domainMailOps.saveMtaSts(domain.id, { mode: "off" }))).status).toBe(403);
    });
  });

  describe("reports", () => {
    it("gives empty DMARC and TLS summaries with the address to publish", async () => {
      for (const days of [7, 30, 90] as const) {
        const dmarc = await owner.domainMailOps.dmarc(domain.id, days);
        expectShape(dmarc, ["domainId", "reportAddress", "suggestedRecord", "days", "totals", "sources", "unknownSenders", "daily", "reporters", "lastReportAt"]);
        expect(dmarc).toMatchObject({ days, reportAddress: "dmarc-reports@example.org", sources: [], unknownSenders: [], daily: [], reporters: [], lastReportAt: null });
        expect(dmarc.totals).toEqual({ messages: 0, passed: 0, failed: 0, dkimAligned: 0, spfAligned: 0 });
        expect(dmarc.suggestedRecord).toBe("v=DMARC1; p=none; rua=mailto:dmarc-reports@example.org");
      }
      const tls = await dee.domainMailOps.tlsReports(domain.id);
      expectShape(tls, ["domainId", "reportAddress", "suggestedRecord", "days", "totals", "failures", "reports", "lastReportAt"]);
      expect(tls).toMatchObject({ days: 30, reportAddress: "tls-reports@example.org", failures: [], reports: [], lastReportAt: null });
      expect(tls.totals).toEqual({ sessions: 0, success: 0, failure: 0 });
      const reports = await owner.domainMailOps.dmarcReports(domain.id, { page: 1, pageSize: 10 });
      expectShape(reports, ["items", "total", "page", "pageSize"]);
      expect(reports.total).toBe(0);
    });

    it("keeps the report addresses for the mail system", async () => {
      const refused = await failure(owner.mailboxes.create({ domainId: domain.id, localPart: "dmarc-reports", password: "a-long-mailbox-password" }));
      expect(refused.status).toBe(400);
    });
  });

  describe("spam handling and held mail", () => {
    it("refuses spam by default and can be set to hold it", async () => {
      const policy = await owner.domainMailOps.quarantinePolicy(domain.id);
      expectShape(policy, ["domainId", "mode", "userRelease", "digest", "retentionDays", "updatedAt"]);
      expect(policy).toEqual({ domainId: domain.id, mode: "refuse", userRelease: false, digest: false, retentionDays: 14, updatedAt: null });
      const saved = await owner.domainMailOps.saveQuarantinePolicy(domain.id, { mode: "hold", userRelease: true, digest: true, retentionDays: 7 });
      expect(saved).toMatchObject({ mode: "hold", userRelease: true, digest: true, retentionDays: 7 });
      expect(saved.updatedAt).toMatch(/^\d{4}-/);
      const tooLong = await failure(owner.domainMailOps.saveQuarantinePolicy(domain.id, { mode: "hold", userRelease: false, digest: false, retentionDays: 31 }));
      expect(tooLong.fields.retentionDays).toMatch(/\S/);
      expect((await failure(dee.domainMailOps.saveQuarantinePolicy(domain.id, { mode: "refuse", userRelease: false, digest: false, retentionDays: 14 }))).status).toBe(403);
      expect((await dee.domainMailOps.quarantinePolicy(domain.id)).mode).toBe("hold");
    });

    it("lists no held mail, for every status filter", async () => {
      for (const status of ["held", "released", "deleted", "expired"] as const) {
        const page = await owner.quarantine.list({ status, domainId: domain.id, q: "anything" });
        expectShape(page, ["items", "total", "page", "pageSize"]);
        expect(page.total).toBe(0);
      }
      expect((await dee.quarantine.list()).total).toBe(0);
      expect((await failure(owner.quarantine.get("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
      expect((await failure(owner.quarantine.release("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    });

    it("turns away a review link that is not genuine", async () => {
      for (const call of [owner.quarantine.link("bogus.token"), owner.quarantine.linkRelease("bogus.token"), owner.quarantine.linkDelete("bogus.token")]) {
        const error = await failure(call);
        expect(error.status).toBe(404);
        expect(error.code).toBe("link_invalid");
      }
    });
  });
});

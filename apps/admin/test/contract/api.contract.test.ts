/**
 * Contract test: the panel's real API client (src/lib/api) against the real
 * Rexo API (apps/api), over HTTP, with a real PostgreSQL and Redis.
 *
 * Every call goes through the same functions the screens use, with a cookie
 * jar standing in for the browser. Each answer is checked field by field
 * against the types in src/lib/api/types.ts, so a field the API renames,
 * adds or drops fails here instead of in someone's browser.
 *
 * The tests in this file run in order and share one server, as a person
 * setting up a new server would: setup, sign-in, organisations, domains,
 * DNS, mailboxes, aliases, administrators, two-step sign-in, tokens, queue,
 * services, audit log, statistics, clean-up.
 */
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApi, type Api } from "../../src/lib/api";
import { ApiError, createHttp } from "../../src/lib/api/client";
import { resetLinkFor } from "../../src/lib/password-reset";
import { ACCESS_PRESETS, accessPills, currentPreset } from "../../src/lib/mailbox-access";
import type { Admin, Alias, Domain, GroupDetail, Mailbox, Organization, SharedMailboxDetail, TraceMessageSummary } from "../../src/lib/api/types";
import { INTERNAL_TOKEN, QUEUE_AGENT_TOKEN, startStack } from "./stack.mjs";

type Stack = Awaited<ReturnType<typeof startStack>>;

interface Browser {
  api: Api;
  cookies: Map<string, string>;
  /** How many times the client reported that the session had ended. */
  signedOut: () => number;
}

/** One browser: its own cookie jar, and the panel's client on top of it. */
function browser(stack: Stack): Browser {
  const cookies = new Map<string, string>();
  let signedOut = 0;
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
    // HttpOnly cookies are invisible to page scripts, as in a real browser.
    getCookies: () =>
      [...cookies]
        .filter(([k]) => k !== "rexo_session")
        .map(([k, v]) => `${k}=${v}`)
        .join("; "),
    onUnauthorized: () => {
      signedOut += 1;
    },
  });
  return { api: createApi(http), cookies, signedOut: () => signedOut };
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const result = await promise.then(
    (value) => ({ resolved: value }),
    (error: unknown) => error,
  );
  expect(result, "expected the call to be refused").toBeInstanceOf(ApiError);
  const error = result as ApiError;
  // Every refusal comes from the API itself, in its error format, with a request id.
  expect(error.fromApi).toBe(true);
  expect(error.requestId).toMatch(/\S/);
  expect(error.message).toMatch(/\S/);
  return error;
}

/**
 * The object has every required field, and nothing beyond the required and
 * optional ones. This is what keeps types.ts honest.
 */
function expectShape(value: unknown, required: string[], optional: string[] = []): void {
  expect(value).toBeTypeOf("object");
  const keys = Object.keys(value as object);
  for (const key of required) expect(keys, `missing field "${key}"`).toContain(key);
  const unknown = keys.filter((key) => !required.includes(key) && !optional.includes(key));
  expect(unknown, "fields the panel's types do not know about").toEqual([]);
}

function expectPage(page: unknown): void {
  expectShape(page, ["items", "total", "page", "pageSize"]);
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const ADMIN_PROFILE = ["id", "email", "name", "disabled", "mfaEnabled", "createdAt", "lastLoginAt", "mailboxSignIn"];
const ROLE = ["role", "organizationId", "domainId"];
const ORGANIZATION = ["id", "name", "slug", "suspended", "createdAt", "counts"];
const DOMAIN = [
  "id",
  "organizationId",
  "name",
  "displayName",
  "status",
  "verificationToken",
  "verification",
  "verifiedAt",
  "defaultQuotaMb",
  "catchAllEnabled",
  "dkimSelector",
  "createdAt",
  "counts",
];
const MAILBOX = [
  "id",
  "domainId",
  "address",
  "localPart",
  "displayName",
  "quotaMb",
  "usedMb",
  "usageUpdatedAt",
  "canLogin",
  "canSend",
  "loginWebmail",
  "loginImap",
  "loginSmtp",
  "canReceive",
  // encrypted-storage
  "encryption",
  "createdAt",
];
const ALIAS =["id", "domainId", "source", "destinations", "catchAll", "createdAt"];
const API_TOKEN = ["id", "name", "prefix", "createdAt", "lastUsedAt", "expiresAt"];
// sharing
const SHARED_MAILBOX = ["id", "domainId", "organizationId", "address", "localPart", "displayName", "quotaMb", "usedMb", "canSend", "memberCount", "createdAt"];
const RIGHTS = ["read", "write", "sendAs", "sendOnBehalf"];
const MEMBER = ["mailboxId", "address", "displayName", "rights", "createdAt", "updatedAt"];
const DELEGATE = ["mailboxId", "address", "displayName", "read", "sendOnBehalf", "createdAt", "updatedAt"];
const GROUP = ["id", "domainId", "organizationId", "address", "localPart", "name", "senderPolicy", "moderated", "memberCount", "createdAt", "updatedAt"];
const GROUP_DETAIL = [...GROUP, "members", "allowedSenders", "moderators"];
// --- AI drafting ---
const AI_PROVIDER = ["id", "organizationId", "kind", "name", "baseUrl", "keySet", "keyLast4", "selfHosted", "canManage", "domainsUsing", "createdAt", "updatedAt"];
const AI_DOMAIN = [
  "domainId",
  "domainName",
  "organizationId",
  "enabled",
  "providerId",
  "provider",
  "model",
  "learnFromSent",
  "learnFromSentCount",
  "tone",
  "signature",
  "counts",
  "canManage",
  "updatedAt",
];
const MAIL_SETTINGS = ["organizationId", "allowExternalForwarding", "updatedAt"];

/** RFC 6238 (SHA-1, 6 digits, 30 seconds), to play the part of an authenticator app. */
function totp(secret: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    const value = alphabet.indexOf(char);
    if (value >= 0) bits += value.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const OWNER = { name: "Olive Owner", email: "owner@example.org", password: "correct-horse-battery-1" };
const ORG_ADMIN = { name: "Priya Org", email: "priya@example.net", password: "another-good-password-2" };

describe("admin panel client against the real API", () => {
  let stack: Stack;
  let owner: Browser;

  // Carried from one step to the next.
  let firstOrg: Organization;
  let secondOrg: Organization;
  let domain: Domain;
  let mailbox: Mailbox;
  let alias: Alias;
  let orgAdmin: Admin;
  let domainAdmin: Admin;
  let mfaSecret = "";

  beforeAll(async () => {
    stack = await startStack();
    owner = browser(stack);
  });

  afterAll(async () => {
    await stack?.stop();
  });

  describe("health and first-run setup", () => {
    it("reports health with a version, commit and channel", async () => {
      const health = await owner.api.health();
      expectShape(health, ["status", "version", "commit", "channel"]);
      // REXO_VERSION is "contract-test" with no commit and no version.json: not a release.
      expect(health).toEqual({ status: "ok", version: "contract-test", commit: null, channel: "branch" });
    });

    it("says a new server needs setup, and that nobody is signed in", async () => {
      expect(await owner.api.setup.status()).toEqual({ needsSetup: true });
      const error = await failure(owner.api.auth.me());
      expect(error.status).toBe(401);
      expect(error.code).toBe("unauthorized");
      // Asking "who am I" while signed out is expected, not a lost session.
      expect(owner.signedOut()).toBe(0);
    });

    it("refuses a wrong setup token with a message for that field", async () => {
      const error = await failure(owner.api.setup.bootstrap({ ...OWNER, token: "not-the-token", organizationName: "Example Trading Ltd" }));
      expect(error.status).toBe(403);
      expect(error.code).toBe("invalid_setup_token");
      expect(error.fields.token).toMatch(/\S/);
    });

    it("refuses a weak owner password with a message for that field", async () => {
      const error = await failure(
        owner.api.setup.bootstrap({ ...OWNER, password: "short", token: stack.bootstrapToken, organizationName: "Example Trading Ltd" }),
      );
      expect(error.status).toBe(400);
      expect(error.code).toBe("validation_failed");
      expect(error.fields.password).toMatch(/at least 10/);
    });

    it("creates the owner and first organisation, and signs the owner in", async () => {
      const result = await owner.api.setup.bootstrap({ ...OWNER, token: stack.bootstrapToken, organizationName: "Example Trading Ltd" });
      expectShape(result, ["admin", "roles", "organization"]);
      expectShape(result.admin, ADMIN_PROFILE);
      expectShape(result.organization, ["id", "name", "slug"]);
      expect(result.admin).toMatchObject({ email: OWNER.email, name: OWNER.name, disabled: false, mfaEnabled: false });
      expect(result.roles).toEqual([{ role: "owner", organizationId: null, domainId: null }]);
      expect(result.organization).toMatchObject({ name: "Example Trading Ltd", slug: "example-trading-ltd" });

      // Signed in by bootstrap itself: both cookies are set and /auth/me works straight away.
      expect(owner.cookies.has("rexo_session")).toBe(true);
      expect(owner.cookies.has("rexo_csrf")).toBe(true);
      const me = await owner.api.auth.me();
      expectShape(me, ["admin", "roles", "organizations", "campaignsEnabled"]);
      // No REXO_CAMPAIGNS here (a server installed before the question): marketing stays on.
      expect(me.campaignsEnabled).toBe(true);
      expectShape(me.admin, ADMIN_PROFILE);
      expect(me.admin.id).toBe(result.admin.id);
      expect(me.admin.createdAt).toMatch(ISO);
      expect(await owner.api.setup.status()).toEqual({ needsSetup: false });
    });

    it("works only once", async () => {
      const error = await failure(
        browser(stack).api.setup.bootstrap({ ...OWNER, token: stack.bootstrapToken, organizationName: "Second Try Ltd" }),
      );
      expect(error.status).toBe(409);
    });
  });

  describe("sign-in, sign-out and CSRF", () => {
    it("refuses a wrong password without asking for a code", async () => {
      const error = await failure(browser(stack).api.auth.login({ email: OWNER.email, password: "wrong-password-123" }));
      expect(error.status).toBe(401);
      expect(error.code).toBe("invalid_credentials");
      expect(error.mfaRequired).toBe(false);
    });

    it("signs in and returns the administrator with roles", async () => {
      const other = browser(stack);
      const me = await other.api.auth.login({ email: OWNER.email, password: OWNER.password });
      expectShape(me, ["admin", "roles"]);
      expectShape(me.admin, ADMIN_PROFILE);
      for (const role of me.roles) expectShape(role, ROLE);
      expect(me.admin.lastLoginAt).toMatch(ISO);
      expect(other.cookies.has("rexo_session")).toBe(true);

      expect(await other.api.auth.logout()).toEqual({ ok: true });
      expect(other.cookies.has("rexo_session")).toBe(false);
      expect((await failure(other.api.auth.me())).status).toBe(401);
    });

    it("needs the X-Rexo-CSRF header on changes, which the client adds from the cookie", async () => {
      const raw = await fetch(`${stack.apiUrl}/organizations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `rexo_session=${owner.cookies.get("rexo_session")}` },
        body: JSON.stringify({ name: "No Header Ltd" }),
      });
      expect(raw.status).toBe(403);
      expect(((await raw.json()) as { error: { code: string } }).error.code).toBe("csrf_failed");
      // The same request through the client succeeds (next test).
    });

    it("refuses query parameters it does not know, which is why the client sends only the documented ones", async () => {
      const raw = await fetch(`${stack.apiUrl}/mailboxes?colour=blue`, {
        headers: { Cookie: `rexo_session=${owner.cookies.get("rexo_session")}` },
      });
      expect(raw.status).toBe(400);
    });
  });

  describe("organisations", () => {
    it("lists, creates, reads, renames, suspends and restores", async () => {
      const list = await owner.api.organizations.list({ page: 1, pageSize: 10 });
      expectPage(list);
      expect(list).toMatchObject({ total: 1, page: 1, pageSize: 10 });
      firstOrg = list.items[0];
      expectShape(firstOrg, ORGANIZATION);
      expectShape(firstOrg.counts, ["domains", "mailboxes"]);
      expect(firstOrg).toMatchObject({ name: "Example Trading Ltd", suspended: false, counts: { domains: 0, mailboxes: 0 } });

      secondOrg = await owner.api.organizations.create({ name: "Harbour Bakery" });
      expectShape(secondOrg, ORGANIZATION);
      expect(secondOrg).toMatchObject({ name: "Harbour Bakery", slug: "harbour-bakery", suspended: false });
      expect(secondOrg.id).toMatch(UUID);
      expect(secondOrg.createdAt).toMatch(ISO);

      expect((await owner.api.organizations.get(secondOrg.id)).name).toBe("Harbour Bakery");
      expect((await owner.api.organizations.update(secondOrg.id, { name: "Harbour Bakery Ltd" })).name).toBe("Harbour Bakery Ltd");
      expect((await owner.api.organizations.update(secondOrg.id, { suspended: true })).suspended).toBe(true);
      expect((await owner.api.organizations.update(secondOrg.id, { suspended: false })).suspended).toBe(false);

      const searched = await owner.api.organizations.list({ q: "harbour" });
      expect(searched.items.map((org) => org.id)).toEqual([secondOrg.id]);
    });

    it("answers 404 in the error format for one that does not exist", async () => {
      const error = await failure(owner.api.organizations.get("00000000-0000-4000-8000-000000000000"));
      expect(error.status).toBe(404);
      expect(error.code).toBe("not_found");
    });
  });

  describe("domains, ownership and DNS", () => {
    it("adds a domain as the server owner, which is verified at once and still carries the record an administrator would publish", async () => {
      // With two organisations the owner has to say which one.
      const unclear = await failure(owner.api.domains.create({ name: "example.org" }));
      expect(unclear.fields.organizationId).toMatch(/\S/);

      domain = await owner.api.domains.create({ organizationId: firstOrg.id, name: "Example.ORG", defaultQuotaMb: 2048 });
      expectShape(domain, DOMAIN);
      expectShape(domain.verification, ["name", "value"]);
      expectShape(domain.counts, ["mailboxes", "aliases"]);
      expect(domain).toMatchObject({
        organizationId: firstOrg.id,
        name: "example.org",
        displayName: "example.org",
        status: "verified",
        defaultQuotaMb: 2048,
        catchAllEnabled: false,
        counts: { mailboxes: 0, aliases: 0 },
      });
      expect(domain.verification).toEqual({
        name: "_rexo-verify.example.org",
        value: `rexo-verify=${domain.verificationToken}`,
      });
      expect(domain.dkimSelector).toMatch(/^rexo\d{6}/);
      // What the setup and Add a domain wizards read to skip "Prove ownership".
      expect(domain.verifiedAt).toMatch(ISO);
    });

    it("explains a duplicate and an invalid name against the name field", async () => {
      const duplicate = await failure(owner.api.domains.create({ organizationId: firstOrg.id, name: "example.org" }));
      expect(duplicate.status).toBe(409);
      expect(duplicate.code).toBe("domain_exists");
      expect(duplicate.fields.name).toMatch(/\S/);

      const invalid = await failure(owner.api.domains.create({ organizationId: firstOrg.id, name: "not a domain" }));
      expect(invalid.status).toBe(400);
      expect(invalid.fields.name).toMatch(/\S/);
    });

    it("filters the list by organisation, status and search", async () => {
      const other = await owner.api.domains.create({ organizationId: secondOrg.id, name: "bakery.example" });
      const all = await owner.api.domains.list();
      expectPage(all);
      expect(all.items.map((d) => d.name)).toEqual(["bakery.example", "example.org"]);
      for (const item of all.items) expectShape(item, DOMAIN);

      expect((await owner.api.domains.list({ organizationId: secondOrg.id })).items.map((d) => d.id)).toEqual([other.id]);
      expect((await owner.api.domains.list({ status: "pending" })).total).toBe(0);
      expect((await owner.api.domains.list({ status: "verified" })).total).toBe(2);
      expect((await owner.api.domains.list({ q: "bakery", page: 1, pageSize: 5 })).items.map((d) => d.id)).toEqual([other.id]);

      // Empty, so it goes without `force`.
      // Mail folders are named after ids, which are never used again, not after the domain's name.
      expect(await owner.api.domains.remove(other.id)).toMatchObject({ ok: true, mailKeptOnDisk: true, maildir: `${other.id}/`, mailboxesDeleted: 0 });
    });

    it("answers an ownership check on the owner's domain with already verified", async () => {
      const again = await owner.api.domains.verify(domain.id);
      expectShape(again, [...DOMAIN, "verified", "found", "message"]);
      expect(again).toMatchObject({ verified: true, found: [], status: "verified" });
      expect(again.message).toMatch(/already verified/);

      domain = await owner.api.domains.get(domain.id);
      expectShape(domain, DOMAIN);
      expect(domain.status).toBe("verified");
    });

    it("reports DNS health: all missing, then correct once the expected records are published", async () => {
      const before = await owner.api.domains.dns(domain.id);
      expectShape(before, ["records", "checkedAt"]);
      expect(before.checkedAt).toMatch(ISO);
      expect(before.records.map((r) => r.type)).toEqual(["MX", "SPF", "DKIM", "DMARC", "PTR", "TLS-RPT"]);
      expect(before.records.map((r) => r.recordType)).toEqual(["MX", "TXT", "TXT", "TXT", "PTR", "TXT"]);
      for (const record of before.records) {
        expectShape(record, ["type", "recordType", "name", "expected", "found", "status", "help", "lookupFailed"]);
        expect(record).toMatchObject({ status: "missing", found: [], lookupFailed: false });
        expect(record.help).toMatch(/\S/);
        expect(record.expected).toMatch(/\S/);
      }
      const byType = Object.fromEntries(before.records.map((r) => [r.type, r]));
      expect(byType.MX).toMatchObject({ name: "example.org", expected: `10 ${stack.hostname}` });
      expect(byType.DKIM.name).toBe(`${domain.dkimSelector}._domainkey.example.org`);
      expect(byType.DKIM.expected).toMatch(/^v=DKIM1; k=rsa; p=/);

      // Publish exactly what the API asked for.
      stack.dns.setMx("example.org", [{ priority: 10, exchange: stack.hostname }]);
      stack.dns.setTxt("example.org", [byType.SPF.expected]);
      stack.dns.setTxt(byType.DKIM.name, [byType.DKIM.expected]);
      stack.dns.setTxt(byType.DMARC.name, [byType.DMARC.expected]);
      stack.dns.setPtr(stack.publicIp, [stack.hostname]);
      stack.dns.setTxt(byType["TLS-RPT"].name, [byType["TLS-RPT"].expected]);

      const after = await owner.api.domains.dns(domain.id);
      expect(after.records.map((r) => [r.type, r.status, r.lookupFailed])).toEqual([
        ["MX", "ok", false],
        ["SPF", "ok", false],
        ["DKIM", "ok", false],
        ["DMARC", "ok", false],
        ["PTR", "ok", false],
        ["TLS-RPT", "ok", false],
      ]);
      // Correct records still come with a sentence, and with what was found.
      for (const record of after.records) {
        expect(record.help).toMatch(/\S/);
        expect(record.found.length).toBeGreaterThan(0);
      }
    });

    it("marks a record it could not look up instead of calling it missing for certain", async () => {
      // The DNS server answers "server failure" for this name: MX and SPF both live there.
      stack.dns.fail("example.org");
      const report = await owner.api.domains.dns(domain.id);
      const byType = Object.fromEntries(report.records.map((r) => [r.type, r]));
      for (const type of ["MX", "SPF"]) {
        expect(byType[type]).toMatchObject({ status: "missing", lookupFailed: true, found: [] });
        expect(byType[type].help).toMatch(/could not be checked/);
        // What to publish is still shown.
        expect(byType[type].expected).toMatch(/\S/);
      }
      for (const type of ["DKIM", "DMARC", "PTR", "TLS-RPT"]) expect(byType[type]).toMatchObject({ status: "ok", lookupFailed: false });
      stack.dns.recover("example.org");
      expect((await owner.api.domains.dns(domain.id)).records.every((r) => r.status === "ok" && !r.lookupFailed)).toBe(true);
    });

    it("changes the default quota and catch-all, and suspends and restores without losing verification", async () => {
      const updated = await owner.api.domains.update(domain.id, { defaultQuotaMb: 1024 });
      expectShape(updated, DOMAIN);
      expect(updated.defaultQuotaMb).toBe(1024);

      const suspended = await owner.api.domains.update(domain.id, { suspended: true });
      expect(suspended.status).toBe("suspended");
      // Why the panel reads verifiedAt, not status, to decide whether to ask for verification.
      expect(suspended.verifiedAt).toMatch(ISO);
      expect((await owner.api.domains.list({ status: "suspended" })).total).toBe(1);

      domain = await owner.api.domains.update(domain.id, { suspended: false });
      expect(domain.status).toBe("verified");
    });

    it("replaces the DKIM key and returns the record to publish", async () => {
      const rotation = await owner.api.domains.rotateDkim(domain.id);
      expectShape(rotation, ["selector", "record", "previousSelector", "previousExpiresAt", "message"]);
      expectShape(rotation.record, ["name", "value"]);
      expect(rotation.previousSelector).toBe(domain.dkimSelector);
      expect(rotation.selector).not.toBe(domain.dkimSelector);
      expect(rotation.record.name).toBe(`${rotation.selector}._domainkey.example.org`);
      expect(rotation.record.value).toMatch(/^v=DKIM1; k=rsa; p=/);
      expect(rotation.previousExpiresAt).toMatch(ISO);
      expect(rotation.message).toMatch(/\S/);

      domain = await owner.api.domains.get(domain.id);
      expect(domain.dkimSelector).toBe(rotation.selector);
      // The DNS check now asks for the new record.
      const dkim = (await owner.api.domains.dns(domain.id)).records.find((r) => r.type === "DKIM");
      expect(dkim).toMatchObject({ name: rotation.record.name, expected: rotation.record.value, status: "missing" });
    });
  });

  describe("mailboxes", () => {
    it("creates a mailbox with the domain's default quota", async () => {
      mailbox = await owner.api.mailboxes.create({
        domainId: domain.id,
        localPart: "Hana",
        displayName: "Hana Sato",
        password: "a-long-mailbox-password-1",
      });
      expectShape(mailbox, MAILBOX);
      expect(mailbox).toMatchObject({
        domainId: domain.id,
        address: "hana@example.org",
        localPart: "hana",
        displayName: "Hana Sato",
        quotaMb: 1024,
        canLogin: true,
        canSend: true,
      });
      // Dovecot has not counted anything yet: usage is unknown, which is not the same as empty.
      expect(mailbox.usedMb).toBeNull();
      expect(mailbox.usageUpdatedAt).toBeNull();
      expect(mailbox.createdAt).toMatch(ISO);
    });

    it("explains what is wrong against the right field", async () => {
      const taken = await failure(
        owner.api.mailboxes.create({ domainId: domain.id, localPart: "hana", password: "a-long-mailbox-password-1" }),
      );
      expect(taken.status).toBe(409);
      expect(taken.code).toBe("address_taken");
      expect(taken.fields.localPart).toMatch(/\S/);

      const weak = await failure(owner.api.mailboxes.create({ domainId: domain.id, localPart: "omar", password: "short" }));
      expect(weak.status).toBe(400);
      expect(weak.fields.password).toMatch(/at least 10/);

      const plus = await failure(
        owner.api.mailboxes.create({ domainId: domain.id, localPart: "omar+news", password: "a-long-mailbox-password-1" }),
      );
      expect(plus.fields.localPart).toMatch(/\S/);

      const role = await failure(
        owner.api.mailboxes.create({ domainId: domain.id, localPart: "postmaster", password: "a-long-mailbox-password-1" }),
      );
      expect(role.fields.localPart).toMatch(/alias/);
    });

    it("lists with paging, search and both filters", async () => {
      await owner.api.mailboxes.create({ domainId: domain.id, localPart: "omar", password: "a-long-mailbox-password-2", quotaMb: 0 });
      await owner.api.mailboxes.create({ domainId: domain.id, localPart: "accounts", displayName: "Accounts", password: "a-long-mailbox-password-3" });

      const first = await owner.api.mailboxes.list({ page: 1, pageSize: 2 });
      expectPage(first);
      expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2 });
      expect(first.items.map((m) => m.address)).toEqual(["accounts@example.org", "hana@example.org"]);
      for (const item of first.items) expectShape(item, MAILBOX);
      const second = await owner.api.mailboxes.list({ page: 2, pageSize: 2 });
      expect(second.items.map((m) => m.address)).toEqual(["omar@example.org"]);
      expect(second.items[0].quotaMb).toBe(0);

      expect((await owner.api.mailboxes.list({ q: "sato" })).items.map((m) => m.id)).toEqual([mailbox.id]);
      expect((await owner.api.mailboxes.list({ domainId: domain.id })).total).toBe(3);
      expect((await owner.api.mailboxes.list({ organizationId: firstOrg.id })).total).toBe(3);
      expect((await owner.api.mailboxes.list({ organizationId: secondOrg.id })).total).toBe(0);
    });

    it("reports how much mail each mailbox holds once Dovecot has counted it", async () => {
      expect(await owner.api.overview()).toMatchObject({ storageUsedMb: null, usageUpdatedAt: null });

      // 1536 KiB is 1.5 MB. "accounts" is left out, as a mailbox newer than the count would be.
      await stack.writeUsage({ "hana@example.org": 1536, "omar@example.org": 0 });
      const hana = await owner.api.mailboxes.get(mailbox.id);
      expect(hana.usedMb).toBe(1.5);
      expect(hana.usageUpdatedAt).toMatch(ISO);

      const byAddress = Object.fromEntries((await owner.api.mailboxes.list()).items.map((m) => [m.address, m]));
      expect(byAddress["omar@example.org"].usedMb).toBe(0);
      // Counted, but this mailbox was not in the count: still unknown, and the time of the count is given.
      expect(byAddress["accounts@example.org"].usedMb).toBeNull();
      expect(byAddress["accounts@example.org"].usageUpdatedAt).toMatch(ISO);

      const overview = await owner.api.overview();
      expect(overview.storageUsedMb).toBe(1.5);
      expect(overview.usageUpdatedAt).toMatch(ISO);
    });

    it("changes details and both switches, sets a password and reads one back", async () => {
      const updated = await owner.api.mailboxes.update(mailbox.id, { displayName: "Hana S.", quotaMb: 4096, canSend: false });
      expectShape(updated, MAILBOX);
      expect(updated).toMatchObject({ displayName: "Hana S.", quotaMb: 4096, canLogin: true, canSend: false });
      expect((await owner.api.mailboxes.update(mailbox.id, { canLogin: false })).canLogin).toBe(false);
      mailbox = await owner.api.mailboxes.update(mailbox.id, { canLogin: true, canSend: true });
      expect(mailbox).toMatchObject({ loginWebmail: true, loginImap: true, loginSmtp: true, canReceive: true });

      expect(await owner.api.mailboxes.setPassword(mailbox.id, "a-brand-new-password-9")).toEqual({ ok: true });
      const weak = await failure(owner.api.mailboxes.setPassword(mailbox.id, "short"));
      expect(weak.fields.password).toMatch(/\S/);

      expect((await owner.api.mailboxes.get(mailbox.id)).address).toBe("hana@example.org");
      expect((await owner.api.domains.get(domain.id)).counts.mailboxes).toBe(3);
    });

    it("sets the access switches one by one and as the SMTP only preset", async () => {
      const smtpOnly = ACCESS_PRESETS.find((p) => p.id === "smtpOnly")!;
      const device = await owner.api.mailboxes.update(mailbox.id, smtpOnly.apply(mailbox));
      expectShape(device, MAILBOX);
      expect(device).toMatchObject({ canLogin: true, loginWebmail: false, loginImap: false, loginSmtp: true, canSend: true, canReceive: true });
      expect(currentPreset(device)).toBe("smtpOnly");
      const paused = await owner.api.mailboxes.update(mailbox.id, { canReceive: false });
      expect(accessPills(paused).map((p) => p.label)).toEqual(["SMTP only", "Receiving paused"]);
      // The old single switch cannot be mixed with the new ones.
      const mixed = await failure(owner.api.mailboxes.update(mailbox.id, { canLogin: true, loginImap: false }));
      expect(mixed.fields.canLogin).toMatch(/either canLogin or the separate sign-in switches/);
      mailbox = await owner.api.mailboxes.update(mailbox.id, { ...ACCESS_PRESETS.find((p) => p.id === "full")!.apply(paused), canReceive: true });
      expect(currentPreset(mailbox)).toBe("full");
      expect(accessPills(mailbox)).toEqual([]);
    });
  });

  describe("aliases", () => {
    it("creates an alias from its local part and lists it", async () => {
      alias = await owner.api.aliases.create({
        domainId: domain.id,
        localPart: "Sales",
        destinations: ["hana@example.org", "OMAR@example.org"],
      });
      expectShape(alias, ALIAS);
      expect(alias).toMatchObject({
        domainId: domain.id,
        source: "sales@example.org",
        destinations: ["hana@example.org", "omar@example.org"],
        catchAll: false,
      });

      const list = await owner.api.aliases.list({ domainId: domain.id, page: 1, pageSize: 10 });
      expectPage(list);
      expect(list.items.map((a) => a.source)).toEqual(["sales@example.org"]);
      expect((await owner.api.aliases.list({ q: "sales" })).total).toBe(1);
      expect((await owner.api.aliases.list({ organizationId: secondOrg.id })).total).toBe(0);
    });

    it("reports clashes against `source` and bad destinations against `destinations`", async () => {
      const again = await failure(owner.api.aliases.create({ domainId: domain.id, localPart: "sales", destinations: ["hana@example.org"] }));
      expect(again.status).toBe(409);
      expect(again.fields.source).toMatch(/\S/);

      const isMailbox = await failure(owner.api.aliases.create({ domainId: domain.id, localPart: "hana", destinations: ["omar@example.org"] }));
      expect(isMailbox.fields.source).toMatch(/mailbox/);

      const badDestination = await failure(owner.api.aliases.create({ domainId: domain.id, localPart: "info", destinations: ["not-an-address"] }));
      expect(badDestination.status).toBe(400);
      expect(badDestination.fields.destinations).toMatch(/\S/);

      const badLocal = await failure(owner.api.aliases.create({ domainId: domain.id, localPart: "bad name", destinations: ["hana@example.org"] }));
      expect(badLocal.fields.localPart).toMatch(/\S/);
    });

    it("only delivers inside the organisation while forwarding is off, and says so against `destinations`", async () => {
      const settings = await owner.api.organizations.mailSettings(firstOrg.id);
      expectShape(settings, MAIL_SETTINGS);
      expect(settings).toEqual({ organizationId: firstOrg.id, allowExternalForwarding: false, updatedAt: null });
      const outside = await failure(
        owner.api.aliases.create({ domainId: domain.id, localPart: "outside", destinations: ["someone@elsewhere.example"] }),
      );
      expect(outside.status).toBe(422);
      expect(outside.code).toBe("forwarding_disabled");
      expect(outside.fields.destinations).toMatch(/\S/);

      // An address on this domain that does not exist yet.
      const missing = await failure(owner.api.aliases.create({ domainId: domain.id, localPart: "team", destinations: ["nobody@example.org"] }));
      expect(missing.status).toBe(422);
      expect(missing.code).toBe("destination_not_found");
      expect(missing.fields.destinations).toMatch(/\S/);

      // An alias may deliver to another alias in the organisation.
      const chained = await owner.api.aliases.create({ domainId: domain.id, localPart: "team", destinations: ["sales@example.org"] });
      expect(chained.destinations).toEqual(["sales@example.org"]);
      expect(await owner.api.aliases.remove(chained.id)).toEqual({ ok: true });
    });

    it("forwards to other servers once the organisation allows it, and turns that off again", async () => {
      const on = await owner.api.organizations.updateMailSettings(firstOrg.id, { allowExternalForwarding: true });
      expectShape(on, MAIL_SETTINGS);
      expect(on.allowExternalForwarding).toBe(true);
      expect(on.updatedAt).toEqual(expect.any(String));
      const fwd = await owner.api.aliases.create({ domainId: domain.id, localPart: "outside", destinations: ["someone@elsewhere.example"] });
      expectShape(fwd, ALIAS);
      expect(fwd.destinations).toEqual(["someone@elsewhere.example"]);
      // The server's own name carries returned mail, so it is refused.
      const own = await failure(owner.api.aliases.create({ domainId: domain.id, localPart: "own", destinations: [`x@${stack.hostname}`] }));
      expect(own.code).toBe("destination_not_allowed");
      expect(await owner.api.aliases.remove(fwd.id)).toEqual({ ok: true });

      const off = await owner.api.organizations.updateMailSettings(firstOrg.id, { allowExternalForwarding: false });
      expect(off.allowExternalForwarding).toBe(false);
      // The API refuses unknown fields, so the panel sends exactly this one.
      const extra = await failure(owner.api.http.patch(`/organizations/${firstOrg.id}/mail-settings`, { body: { allowExternalForwarding: true, other: 1 } }));
      expect(extra.status).toBe(400);
      expect((await owner.api.audit({ action: "organization.forwarding_*" })).items.map((e) => e.action).sort()).toEqual([
        "organization.forwarding_disable",
        "organization.forwarding_enable",
      ]);
    });

    it("allows a catch-all only once the domain's settings allow it", async () => {
      const refused = await failure(owner.api.aliases.create({ domainId: domain.id, source: "*", destinations: ["hana@example.org"] }));
      expect(refused.code).toBe("catch_all_disabled");
      expect(refused.fields.source).toMatch(/\S/);

      domain = await owner.api.domains.update(domain.id, { catchAllEnabled: true });
      expect(domain.catchAllEnabled).toBe(true);
      // A catch-all may only deliver to a mailbox, not to another alias.
      const toAlias = await failure(owner.api.aliases.create({ domainId: domain.id, source: "*", destinations: ["sales@example.org"] }));
      expect(toAlias.status).toBe(422);
      expect(toAlias.code).toBe("catch_all_needs_mailbox");
      expect(toAlias.fields.destinations).toMatch(/\S/);

      const catchAll = await owner.api.aliases.create({ domainId: domain.id, source: "*", destinations: ["hana@example.org"] });
      expectShape(catchAll, ALIAS);
      expect(catchAll).toMatchObject({ source: "@example.org", catchAll: true });

      expect(await owner.api.aliases.remove(catchAll.id)).toEqual({ ok: true });
      expect((await failure(owner.api.aliases.remove(catchAll.id))).status).toBe(404);
    });
  });

  // --- sharing ---
  describe("shared mailboxes, delegation and groups", () => {
    let shared: SharedMailboxDetail;
    let crew: GroupDetail;
    let leads: GroupDetail;

    it("creates a shared mailbox, which is kept out of the mailbox list", async () => {
      shared = await owner.api.sharedMailboxes.create({ domainId: domain.id, localPart: "Support", displayName: "Customer support" });
      expectShape(shared, [...SHARED_MAILBOX, "members"]);
      expect(shared).toMatchObject({
        domainId: domain.id,
        organizationId: firstOrg.id,
        address: "support@example.org",
        localPart: "support",
        displayName: "Customer support",
        quotaMb: 1024,
        canSend: true,
        memberCount: 0,
        members: [],
      });
      expect(shared.createdAt).toMatch(ISO);

      const list = await owner.api.sharedMailboxes.list({ domainId: domain.id, page: 1, pageSize: 10 });
      expectPage(list);
      for (const item of list.items) expectShape(item, SHARED_MAILBOX);
      expect(list.items.map((s) => s.address)).toEqual(["support@example.org"]);
      expect((await owner.api.sharedMailboxes.list({ organizationId: secondOrg.id })).total).toBe(0);
      expect((await owner.api.mailboxes.list({ domainId: domain.id })).total).toBe(3);

      const taken = await failure(owner.api.sharedMailboxes.create({ domainId: domain.id, localPart: "hana" }));
      expect(taken.status).toBe(409);
      expect(taken.code).toBe("address_taken");
      expect(taken.fields.localPart).toMatch(/\S/);

      const updated = await owner.api.sharedMailboxes.update(shared.id, { displayName: "Support team", quotaMb: 2048, canSend: false });
      expect(updated).toMatchObject({ displayName: "Support team", quotaMb: 2048, canSend: false });
      shared = await owner.api.sharedMailboxes.update(shared.id, { canSend: true });
    });

    it("adds members with rights, and explains what is wrong against the right field", async () => {
      const member = await owner.api.sharedMailboxes.addMember(shared.id, { address: "Hana@example.org", read: true, sendAs: true });
      expectShape(member, MEMBER);
      expectShape(member.rights, RIGHTS);
      expect(member).toMatchObject({
        mailboxId: mailbox.id,
        address: "hana@example.org",
        rights: { read: true, write: false, sendAs: true, sendOnBehalf: false },
      });

      const again = await failure(owner.api.sharedMailboxes.addMember(shared.id, { address: "hana@example.org", read: true }));
      expect(again.status).toBe(409);
      expect(again.code).toBe("already_member");
      const writeOnly = await failure(owner.api.sharedMailboxes.addMember(shared.id, { address: "omar@example.org", write: true }));
      expect(writeOnly.status).toBe(400);
      expect(writeOnly.fields.write).toMatch(/\S/);
      const nothing = await failure(owner.api.sharedMailboxes.addMember(shared.id, { address: "omar@example.org" }));
      expect(nothing.status).toBe(400);
      const nobody = await failure(owner.api.sharedMailboxes.addMember(shared.id, { address: "nobody@example.org", read: true }));
      expect(nobody.status).toBe(422);
      expect(nobody.fields.address).toMatch(/\S/);

      const omar = await owner.api.sharedMailboxes.addMember(shared.id, { address: "omar@example.org", sendOnBehalf: true });
      const changed = await owner.api.sharedMailboxes.updateMember(shared.id, omar.mailboxId, { write: true, read: true });
      expect(changed.rights).toEqual({ read: true, write: true, sendAs: false, sendOnBehalf: true });

      const members = await owner.api.sharedMailboxes.members(shared.id);
      expectShape(members, ["items"]);
      expect(members.items.map((m) => m.address)).toEqual(["hana@example.org", "omar@example.org"]);
      expect((await owner.api.sharedMailboxes.get(shared.id)).memberCount).toBe(2);

      expect(await owner.api.sharedMailboxes.removeMember(shared.id, omar.mailboxId)).toEqual({ ok: true });
      expect((await failure(owner.api.sharedMailboxes.removeMember(shared.id, omar.mailboxId))).status).toBe(404);
      shared = await owner.api.sharedMailboxes.get(shared.id);
      expect(shared.members.map((m) => m.address)).toEqual(["hana@example.org"]);
    });

    it("lets a personal mailbox be read or sent from on its owner's behalf", async () => {
      expect((await owner.api.delegates.list(mailbox.id)).items).toEqual([]);
      const delegate = await owner.api.delegates.add(mailbox.id, { address: "omar@example.org", read: true });
      expectShape(delegate, DELEGATE);
      expect(delegate).toMatchObject({ address: "omar@example.org", read: true, sendOnBehalf: false });

      const updated = await owner.api.delegates.update(mailbox.id, delegate.mailboxId, { sendOnBehalf: true });
      expect(updated).toMatchObject({ read: true, sendOnBehalf: true });
      expect((await owner.api.delegates.list(mailbox.id)).items.map((d) => d.address)).toEqual(["omar@example.org"]);

      // Only people with their own mailbox can be given access; a shared mailbox is not a person.
      const toShared = await failure(owner.api.delegates.add(mailbox.id, { address: "support@example.org", read: true }));
      expect(toShared.status).toBe(422);
      expect(toShared.fields.address).toMatch(/\S/);
      // A shared mailbox is not managed as a personal mailbox.
      expect((await failure(owner.api.delegates.list(shared.id))).status).toBe(404);

      expect(await owner.api.delegates.remove(mailbox.id, delegate.mailboxId)).toEqual({ ok: true });
      expect((await owner.api.delegates.list(mailbox.id)).items).toEqual([]);
    });

    it("creates groups with members, sender rules and moderation, and refuses loops", async () => {
      crew = await owner.api.groups.create({
        domainId: domain.id,
        localPart: "Crew",
        name: "Crew",
        senderPolicy: "members",
        members: ["hana@example.org", "OMAR@example.org"],
      });
      expectShape(crew, GROUP_DETAIL);
      expect(crew).toMatchObject({
        address: "crew@example.org",
        localPart: "crew",
        organizationId: firstOrg.id,
        senderPolicy: "members",
        moderated: false,
        memberCount: 2,
        allowedSenders: [],
        moderators: [],
      });
      for (const member of crew.members) expectShape(member, ["kind", "id", "address", "name"]);
      expect(crew.members.map((m) => [m.kind, m.address])).toEqual([
        ["mailbox", "hana@example.org"],
        ["mailbox", "omar@example.org"],
      ]);

      const taken = await failure(owner.api.groups.create({ domainId: domain.id, localPart: "sales" }));
      expect(taken.status).toBe(409);
      expect(taken.code).toBe("address_taken");
      const missing = await failure(owner.api.groups.create({ domainId: domain.id, localPart: "nobodies", members: ["nobody@example.org"] }));
      expect(missing.status).toBe(422);
      expect(missing.code).toBe("member_not_found");
      const unmoderated = await failure(owner.api.groups.update(crew.id, { moderated: true }));
      expect(unmoderated.status).toBe(400);
      expect(unmoderated.fields.moderators).toMatch(/\S/);

      crew = await owner.api.groups.update(crew.id, {
        senderPolicy: "list",
        allowedSenders: ["Boss@partner.example", "@partner.example"],
        moderated: true,
        moderators: ["hana@example.org"],
      });
      expect(crew).toMatchObject({ senderPolicy: "list", moderated: true });
      expect([...crew.allowedSenders].sort()).toEqual(["@partner.example", "boss@partner.example"]);
      for (const moderator of crew.moderators) expectShape(moderator, ["mailboxId", "address", "displayName"]);
      expect(crew.moderators.map((m) => m.address)).toEqual(["hana@example.org"]);

      leads = await owner.api.groups.create({ domainId: domain.id, localPart: "leads", members: ["crew@example.org"] });
      expect(leads.members.map((m) => [m.kind, m.address])).toEqual([["group", "crew@example.org"]]);
      const loop = await failure(owner.api.groups.update(crew.id, { members: ["hana@example.org", "leads@example.org"] }));
      expect(loop.status).toBe(400);
      expect(loop.code).toBe("group_loop");

      const list = await owner.api.groups.list({ domainId: domain.id, page: 1, pageSize: 10 });
      expectPage(list);
      for (const item of list.items) expectShape(item, GROUP);
      expect(list.items.map((g) => g.address)).toEqual(["crew@example.org", "leads@example.org"]);
      expect((await owner.api.groups.list({ q: "lead" })).total).toBe(1);
      expect((await owner.api.groups.list({ organizationId: secondOrg.id })).total).toBe(0);
      expect((await owner.api.groups.get(crew.id)).address).toBe("crew@example.org");
    });

    it("records every change in the audit log and cleans up", async () => {
      for (const group of ["shared_mailbox", "delegation", "group"]) {
        expect((await owner.api.audit({ action: `${group}.*` })).total, `events in ${group}.*`).toBeGreaterThan(0);
      }
      expect(await owner.api.groups.remove(leads.id)).toEqual({ ok: true });
      expect(await owner.api.groups.remove(crew.id)).toEqual({ ok: true });
      expect((await failure(owner.api.groups.get(crew.id))).status).toBe(404);

      const deleted = await owner.api.sharedMailboxes.remove(shared.id);
      expectShape(deleted, ["ok", "mailKeptOnDisk", "maildir", "message"]);
      expect(deleted).toMatchObject({ ok: true, mailKeptOnDisk: true, maildir: `${domain.id}/${shared.id}/` });
      expect((await failure(owner.api.sharedMailboxes.get(shared.id))).status).toBe(404);
      expect((await owner.api.sharedMailboxes.list()).total).toBe(0);
    });
  });
  // --- end sharing ---

  describe("administrators and roles", () => {
    it("adds an organisation administrator and a domain administrator", async () => {
      orgAdmin = await owner.api.admins.create({
        name: ORG_ADMIN.name,
        email: ORG_ADMIN.email,
        password: ORG_ADMIN.password,
        roles: [{ role: "org_admin", organizationId: firstOrg.id }],
      });
      expectShape(orgAdmin, [...ADMIN_PROFILE, "passkeys", "roles"]);
      expect(orgAdmin).toMatchObject({ email: ORG_ADMIN.email, disabled: false, mfaEnabled: false, lastLoginAt: null });
      expect(orgAdmin.roles).toEqual([{ role: "org_admin", organizationId: firstOrg.id, domainId: null }]);

      // Only the domain is sent; the API fills in its organisation.
      domainAdmin = await owner.api.admins.create({
        name: "Dee Domain",
        email: "dee@example.net",
        password: "yet-another-password-3",
        roles: [{ role: "domain_admin", domainId: domain.id }],
      });
      expect(domainAdmin.roles).toEqual([{ role: "domain_admin", organizationId: firstOrg.id, domainId: domain.id }]);
    });

    it("explains a duplicate address, a weak password and a role with nothing chosen", async () => {
      const taken = await failure(
        owner.api.admins.create({ name: "Copy", email: ORG_ADMIN.email, password: "some-fine-password-4", roles: [{ role: "owner" }] }),
      );
      expect(taken.status).toBe(409);
      expect(taken.fields.email).toMatch(/\S/);

      const weak = await failure(
        owner.api.admins.create({ name: "Weak", email: "weak@example.net", password: "short", roles: [{ role: "owner" }] }),
      );
      expect(weak.fields.password).toMatch(/\S/);

      const noOrg = await failure(
        owner.api.admins.create({ name: "No Org", email: "noorg@example.net", password: "some-fine-password-5", roles: [{ role: "org_admin" }] }),
      );
      expect(noOrg.status).toBe(400);
      expect(noOrg.fields.roles).toMatch(/\S/);
    });

    it("lists and searches administrators", async () => {
      const list = await owner.api.admins.list({ page: 1, pageSize: 10 });
      expectPage(list);
      expect(list.items.map((a) => a.email)).toEqual(["dee@example.net", OWNER.email, ORG_ADMIN.email]);
      for (const item of list.items) {
        expectShape(item, [...ADMIN_PROFILE, "passkeys", "roles"]);
        for (const role of item.roles) expectShape(role, ROLE);
      }
      expect((await owner.api.admins.list({ q: "priya" })).items.map((a) => a.id)).toEqual([orgAdmin.id]);
    });

    it("renames, changes roles, turns an account off and on, and resets someone's two-step sign-in", async () => {
      expect((await owner.api.admins.update(orgAdmin.id, { name: "Priya Organiser" })).name).toBe("Priya Organiser");

      const moved = await owner.api.admins.update(domainAdmin.id, { roles: [{ role: "org_admin", organizationId: secondOrg.id }] });
      expect(moved.roles).toEqual([{ role: "org_admin", organizationId: secondOrg.id, domainId: null }]);
      domainAdmin = await owner.api.admins.update(domainAdmin.id, { roles: [{ role: "domain_admin", domainId: domain.id }] });

      expect((await owner.api.admins.update(orgAdmin.id, { disabled: true })).disabled).toBe(true);
      const lockedOut = await failure(browser(stack).api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password }));
      expect(lockedOut.status).toBe(403);
      expect(lockedOut.code).toBe("account_disabled");
      orgAdmin = await owner.api.admins.update(orgAdmin.id, { disabled: false });
      expect(orgAdmin.disabled).toBe(false);

      const reset = await owner.api.admins.update(orgAdmin.id, { resetMfa: true });
      expect(reset.mfaEnabled).toBe(false);

      // An administrator can give someone else a new password without knowing the old one.
      await owner.api.admins.update(orgAdmin.id, { password: "a-reset-password-777" });
      await browser(stack).api.auth.login({ email: ORG_ADMIN.email, password: "a-reset-password-777" });
      await owner.api.admins.update(orgAdmin.id, { password: ORG_ADMIN.password });
    });

    it("makes a one-time reset link that the person uses to choose a new password", async () => {
      const theirs = browser(stack);
      await theirs.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });

      const link = await owner.api.admins.passwordResetLink(orgAdmin.id);
      expectShape(link, ["url", "token", "expiresAt"]);
      expect(link.expiresAt).toMatch(ISO);
      // The API's link names the server; the panel builds the same link from the address it is open at.
      expect(link.url).toBe(`https://${stack.hostname}/admin/reset-password#${link.token}`);
      expect(resetLinkFor(`https://${stack.hostname}`, link.token)).toBe(link.url);

      // The page opened from the link, in a browser that is not signed in.
      const visitor = browser(stack);
      const info = await visitor.api.auth.checkPasswordReset(link.token);
      expectShape(info, ["email", "name", "expiresAt"]);
      expect(info.email).toBe(ORG_ADMIN.email);
      const weak = await failure(visitor.api.auth.resetPassword({ token: link.token, password: "short" }));
      expect(weak.status).toBe(400);
      expect(weak.fields.password).toMatch(/\S/);
      const done = await visitor.api.auth.resetPassword({ token: link.token, password: "chosen-by-priya-1" });
      expectShape(done, ["email"]);
      expect(done.email).toBe(ORG_ADMIN.email);

      // Once only, and their other sessions ended.
      const used = await failure(visitor.api.auth.resetPassword({ token: link.token, password: "chosen-again-2" }));
      expect(used.status).toBe(410);
      expect(used.code).toBe("reset_link_invalid");
      expect((await failure(visitor.api.auth.checkPasswordReset(link.token))).code).toBe("reset_link_invalid");
      expect((await failure(theirs.api.auth.me())).status).toBe(401);
      await browser(stack).api.auth.login({ email: ORG_ADMIN.email, password: "chosen-by-priya-1" });
      await owner.api.admins.update(orgAdmin.id, { password: ORG_ADMIN.password });

      const me = (await owner.api.auth.me()).admin;
      expect((await failure(owner.api.admins.passwordResetLink(me.id))).code).toBe("cannot_change_self");
    });

    it("signs someone out everywhere, but never yourself", async () => {
      const theirs = browser(stack);
      await theirs.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });
      const result = await owner.api.admins.signOut(orgAdmin.id);
      expectShape(result, ["signedOut"]);
      expect(result.signedOut).toBeGreaterThanOrEqual(1);
      expect((await failure(theirs.api.auth.me())).status).toBe(401);

      const me = (await owner.api.auth.me()).admin;
      expect((await failure(owner.api.admins.signOut(me.id))).code).toBe("cannot_change_self");
      expect((await owner.api.auth.me()).admin.id).toBe(me.id);
      const listed = (await owner.api.admins.list({ q: "priya" })).items[0];
      expect(listed.passkeys).toBe(0);
    });

    it("lets you change your own name and password, with the current password, but not your own role", async () => {
      const me = (await owner.api.auth.me()).admin;
      expect((await owner.api.admins.update(me.id, { name: "Olive O." })).name).toBe("Olive O.");

      const noCurrent = await failure(owner.api.admins.update(me.id, { password: "a-different-password-8" }));
      expect(noCurrent.status).toBe(400);
      expect(noCurrent.fields.currentPassword).toMatch(/\S/);
      const wrongCurrent = await failure(owner.api.admins.update(me.id, { password: "a-different-password-8", currentPassword: "nope" }));
      expect(wrongCurrent.fields.currentPassword).toMatch(/\S/);
      const weak = await failure(owner.api.admins.update(me.id, { password: "short", currentPassword: OWNER.password }));
      expect(weak.fields.password).toMatch(/\S/);

      const changed = await owner.api.admins.update(me.id, { password: "a-different-password-8", currentPassword: OWNER.password });
      expectShape(changed, [...ADMIN_PROFILE, "passkeys", "roles"]);
      // This browser stays signed in, and the new password is the one that works.
      expect((await owner.api.auth.me()).admin.id).toBe(me.id);
      expect((await failure(browser(stack).api.auth.login({ email: OWNER.email, password: OWNER.password }))).code).toBe("invalid_credentials");
      await browser(stack).api.auth.login({ email: OWNER.email, password: "a-different-password-8" });
      await owner.api.admins.update(me.id, { password: OWNER.password, currentPassword: "a-different-password-8" });

      const ownRole = await failure(owner.api.admins.update(me.id, { roles: [{ role: "org_admin", organizationId: firstOrg.id }] }));
      expect(ownRole.status).toBe(403);
      expect(ownRole.code).toBe("cannot_change_self");
      expect((await failure(owner.api.admins.remove(me.id))).code).toBe("cannot_change_self");
    });

    it("changes email addresses: your own with your password, anyone's as the owner, which signs them out", async () => {
      const me = (await owner.api.auth.me()).admin;
      const noPassword = await failure(owner.api.admins.update(me.id, { email: "olive@example.org" }));
      expect(noPassword.status).toBe(400);
      expect(noPassword.fields.currentPassword).toMatch(/\S/);
      const own = await owner.api.admins.update(me.id, { email: "Olive@Example.org", currentPassword: OWNER.password });
      expectShape(own, [...ADMIN_PROFILE, "passkeys", "roles"]);
      expect(own.email).toBe("olive@example.org");
      // This browser stays signed in under the new address.
      expect((await owner.api.auth.me()).admin.email).toBe("olive@example.org");
      await owner.api.admins.update(me.id, { email: OWNER.email, currentPassword: OWNER.password });

      const taken = await failure(owner.api.admins.update(orgAdmin.id, { email: OWNER.email }));
      expect(taken.status).toBe(409);
      expect(taken.code).toBe("email_taken");
      expect(taken.fields.email).toMatch(/\S/);

      const priya = browser(stack);
      await priya.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });
      // Only an owner may change someone else's address.
      expect((await failure(priya.api.admins.update(domainAdmin.id, { email: "dee.new@example.net" }))).status).toBe(403);

      const moved = await owner.api.admins.update(orgAdmin.id, { email: "priya.new@example.net" });
      expect(moved.email).toBe("priya.new@example.net");
      expect((await failure(priya.api.auth.me())).status).toBe(401);
      await browser(stack).api.auth.login({ email: "priya.new@example.net", password: ORG_ADMIN.password });
      orgAdmin = await owner.api.admins.update(orgAdmin.id, { email: ORG_ADMIN.email });
    });

    it("scopes an organisation administrator to their organisation", async () => {
      const priya = browser(stack);
      const me = await priya.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });
      expect(me.roles).toEqual([{ role: "org_admin", organizationId: firstOrg.id, domainId: null }]);

      expect((await priya.api.organizations.list()).items.map((o) => o.id)).toEqual([firstOrg.id]);
      expect((await priya.api.domains.list()).items.map((d) => d.name)).toEqual(["example.org"]);
      expect((await failure(priya.api.organizations.get(secondOrg.id))).status).toBe(404);

      // Owner-only pages answer 403, which the panel shows as "no access", not as a lost session.
      // One at a time, so no refusal waits unhandled while another is checked.
      for (const denied of [() => priya.api.queue.list(), () => priya.api.services(), () => priya.api.organizations.create({ name: "Mine Ltd" })]) {
        expect((await failure(denied())).status).toBe(403);
      }
      expect(priya.signedOut()).toBe(0);

      // With exactly one organisation the panel may leave organizationId out.
      const extra = await priya.api.domains.create({ name: "second.example" });
      expect(extra.organizationId).toBe(firstOrg.id);
      expect((await priya.api.domains.remove(extra.id)).ok).toBe(true);

      // They see themselves and accounts wholly inside their organisation, never the owner.
      expect((await priya.api.admins.list()).items.map((a) => a.email)).toEqual(["dee@example.net", ORG_ADMIN.email]);
      expect((await failure(priya.api.admins.create({ name: "X", email: "x@example.net", password: "some-fine-password-6", roles: [{ role: "owner" }] }))).status).toBe(403);

      const stats = await priya.api.overview();
      // Storage is added up over their own mailboxes only; the queue size is the owner's alone.
      expect(stats).toMatchObject({ organizationId: null, organizations: 1, domains: 1, mailboxes: 3, storageUsedMb: 1.5, queueSize: null });
      // Narrowed to their own organisation it is the same; another organisation is not theirs to see.
      expect(await priya.api.overview({ organizationId: firstOrg.id })).toMatchObject({ organizationId: firstOrg.id, mailboxes: 3, storageUsedMb: 1.5, queueSize: null });
      expect((await failure(priya.api.overview({ organizationId: secondOrg.id }))).status).toBe(404);

      // Their own organisation's forwarding switch is theirs to change; another organisation's does not exist for them.
      expect((await priya.api.organizations.updateMailSettings(firstOrg.id, { allowExternalForwarding: true })).allowExternalForwarding).toBe(true);
      expect((await priya.api.organizations.updateMailSettings(firstOrg.id, { allowExternalForwarding: false })).allowExternalForwarding).toBe(false);
      expect((await failure(priya.api.organizations.mailSettings(secondOrg.id))).status).toBe(404);
      expect((await failure(priya.api.organizations.updateMailSettings(secondOrg.id, { allowExternalForwarding: true }))).status).toBe(404);
      expect((await owner.api.organizations.mailSettings(secondOrg.id)).allowExternalForwarding).toBe(false);
    });

    it("lets an organisation administrator take over a name another organisation left unverified, but not one it verified", async () => {
      const priya = browser(stack);
      await priya.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });

      // The owner's domain is verified the moment it is added.
      const held = await owner.api.domains.create({ organizationId: secondOrg.id, name: "held.example" });
      expect(held.status).toBe("verified");

      // Another organisation's verified domain: refused without saying that this server hosts it.
      const refused = await failure(priya.api.domains.create({ name: "held.example" }));
      expect(refused.status).toBe(409);
      expect(refused.code).toBe("domain_unavailable");
      expect(refused.message).toBe("This domain cannot be added.");
      expect(refused.fields.name).toMatch(/\S/);
      // The owner sees everything anyway, so is told the real reason.
      const ownerRefused = await failure(owner.api.domains.create({ organizationId: firstOrg.id, name: "held.example" }));
      expect(ownerRefused.status).toBe(409);
      expect(ownerRefused.code).toBe("domain_exists");

      // A name another organisation's administrator only added, without
      // proving it owns it, can be claimed.
      const samAccount = await owner.api.admins.create({
        name: "Sam Second",
        email: "sam@example.net",
        password: "second-org-password-8",
        roles: [{ role: "org_admin", organizationId: secondOrg.id }],
      });
      const sam = browser(stack);
      await sam.api.auth.login({ email: "sam@example.net", password: "second-org-password-8" });
      const squat = await sam.api.domains.create({ name: "squat.example" });
      expect(squat).toMatchObject({ organizationId: secondOrg.id, status: "pending", verifiedAt: null });
      const claimed = await priya.api.domains.create({ name: "squat.example" });
      expectShape(claimed, DOMAIN);
      expect(claimed).toMatchObject({ organizationId: firstOrg.id, name: "squat.example", status: "pending" });
      expect(claimed.id).not.toBe(squat.id);
      expect((await failure(owner.api.domains.get(squat.id))).status).toBe(404);
      expect((await owner.api.audit({ action: "domain.release" })).items.map((e) => e.organizationId)).toEqual([secondOrg.id]);

      // The owner may also replace a pending entry, and theirs is verified at once.
      const mine = await owner.api.domains.create({ organizationId: secondOrg.id, name: "squat.example" });
      expect(mine).toMatchObject({ organizationId: secondOrg.id, status: "verified" });
      expect((await failure(priya.api.domains.get(claimed.id))).status).toBe(404);
      expect((await failure(priya.api.domains.create({ name: "squat.example" }))).code).toBe("domain_unavailable");

      expect((await owner.api.domains.remove(mine.id)).ok).toBe(true);
      expect((await owner.api.admins.remove(samAccount.id)).ok).toBe(true);
      expect(await owner.api.domains.remove(held.id)).toMatchObject({ ok: true, maildir: `${held.id}/` });
    });

    it("has an organisation administrator prove ownership: not found, then a wrong value, then verified", async () => {
      const priya = browser(stack);
      await priya.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });
      const proof = await priya.api.domains.create({ name: "proof.example" });
      expect(proof).toMatchObject({ status: "pending", verifiedAt: null });

      const missing = await priya.api.domains.verify(proof.id);
      expectShape(missing, [...DOMAIN, "verified", "found", "message"]);
      expect(missing).toMatchObject({ verified: false, found: [], status: "pending", verifiedAt: null });
      expect(missing.message).toMatch(/No TXT record was found/);

      stack.dns.setTxt(proof.verification.name, ["rexo-verify=something-else"]);
      const wrong = await priya.api.domains.verify(proof.id);
      expect(wrong).toMatchObject({ verified: false, found: ["rexo-verify=something-else"], status: "pending" });
      expect(wrong.message).toMatch(/value is different/);

      stack.dns.setTxt(proof.verification.name, [proof.verification.value]);
      const verified = await priya.api.domains.verify(proof.id);
      expect(verified).toMatchObject({ verified: true, status: "verified", found: [proof.verification.value] });
      expect(verified.verifiedAt).toMatch(ISO);
      expect((await priya.api.domains.remove(proof.id)).ok).toBe(true);
    });

    it("limits a domain administrator to their domains", async () => {
      const dee = browser(stack);
      const me = await dee.api.auth.login({ email: "dee@example.net", password: "yet-another-password-3" });
      expect(me.roles).toEqual([{ role: "domain_admin", organizationId: firstOrg.id, domainId: domain.id }]);
      expect((await dee.api.domains.list()).items.map((d) => d.name)).toEqual(["example.org"]);
      expect((await dee.api.mailboxes.list()).total).toBe(3);
      // The panel hides these for this role; the API refuses them regardless.
      expect((await failure(dee.api.domains.create({ name: "third.example" }))).status).toBe(403);
      expect((await failure(dee.api.domains.update(domain.id, { defaultQuotaMb: 1 }))).status).toBe(403);
      expect((await failure(dee.api.admins.list())).status).toBe(403);
      expect((await failure(dee.api.audit())).status).toBe(403);
      // They may see whether their organisation forwards (the alias form says so), but not change it.
      expect((await dee.api.organizations.mailSettings(firstOrg.id)).allowExternalForwarding).toBe(false);
      expect((await failure(dee.api.organizations.updateMailSettings(firstOrg.id, { allowExternalForwarding: true }))).status).toBe(403);
      expect((await failure(dee.api.organizations.mailSettings(secondOrg.id))).status).toBe(404);
    });

    it("removes an administrator", async () => {
      expect(await owner.api.admins.remove(domainAdmin.id)).toEqual({ ok: true });
      expect((await failure(owner.api.admins.remove(domainAdmin.id))).status).toBe(404);
    });
  });

  describe("two-step sign-in", () => {
    it("enrols, confirms with a code, and hands over recovery codes once", async () => {
      const enrollment = await owner.api.auth.mfaEnroll();
      expectShape(enrollment, ["otpauthUrl", "secret"]);
      expect(enrollment.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      expect(enrollment.otpauthUrl).toContain(`secret=${enrollment.secret}`);
      expect(enrollment.secret).toMatch(/^[A-Z2-7]+$/);

      const wrong = await failure(owner.api.auth.mfaConfirm("000000"));
      expect(wrong.status).toBe(400);
      expect(wrong.fields.code).toMatch(/\S/);

      mfaSecret = enrollment.secret;
      const confirmed = await owner.api.auth.mfaConfirm(totp(enrollment.secret));
      expectShape(confirmed, ["mfaEnabled", "recoveryCodes"]);
      expect(confirmed.mfaEnabled).toBe(true);
      expect(confirmed.recoveryCodes).toHaveLength(10);
      for (const code of confirmed.recoveryCodes) expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
      expect((await owner.api.auth.me()).admin.mfaEnabled).toBe(true);

      // Signing in now stops after the password and asks for a code.
      const other = browser(stack);
      const prompt = await failure(other.api.auth.login({ email: OWNER.email, password: OWNER.password }));
      expect(prompt.status).toBe(401);
      expect(prompt.code).toBe("mfa_required");
      expect(prompt.mfaRequired).toBe(true);
      expect(other.signedOut()).toBe(0);

      const badCode = await failure(other.api.auth.login({ email: OWNER.email, password: OWNER.password, totp: "000000" }));
      expect(badCode.status).toBe(401);
      expect(badCode.code).toBe("invalid_mfa_code");
      expect(badCode.mfaRequired).toBe(true);
      expect(badCode.fields.totp).toMatch(/\S/);

      // A recovery code goes in the same field, and works once.
      const recovery = confirmed.recoveryCodes[0];
      const me = await other.api.auth.login({ email: OWNER.email, password: OWNER.password, totp: recovery });
      expect(me.admin.mfaEnabled).toBe(true);
      const reused = await failure(browser(stack).api.auth.login({ email: OWNER.email, password: OWNER.password, totp: recovery }));
      expect(reused.code).toBe("invalid_mfa_code");
    });

    it("makes new recovery codes with the password or a current code, and the old ones stop working", async () => {
      const nothing = await failure(owner.api.auth.regenerateRecoveryCodes({}));
      expect(nothing.status).toBe(400);
      expect(nothing.fields.currentPassword).toMatch(/\S/);
      const wrong = await failure(owner.api.auth.regenerateRecoveryCodes({ currentPassword: "not-my-password" }));
      expect(wrong.fields.currentPassword).toMatch(/\S/);

      const fresh = await owner.api.auth.regenerateRecoveryCodes({ currentPassword: OWNER.password });
      expectShape(fresh, ["recoveryCodes"]);
      expect(fresh.recoveryCodes).toHaveLength(10);
      for (const code of fresh.recoveryCodes) expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);

      // A recovery code cannot be used to make more of them.
      const byRecovery = await failure(owner.api.auth.regenerateRecoveryCodes({ code: fresh.recoveryCodes[0] }));
      expect(byRecovery.fields.code).toMatch(/\S/);
      // The next step's code is already accepted and differs from the one used to confirm.
      const byCode = await owner.api.auth.regenerateRecoveryCodes({ code: totp(mfaSecret, Date.now() + 30_000) });
      expect(byCode.recoveryCodes).toHaveLength(10);
      expect(byCode.recoveryCodes.some((code) => fresh.recoveryCodes.includes(code))).toBe(false);

      const stale = await failure(browser(stack).api.auth.login({ email: OWNER.email, password: OWNER.password, totp: fresh.recoveryCodes[1] }));
      expect(stale.code).toBe("invalid_mfa_code");
      await browser(stack).api.auth.login({ email: OWNER.email, password: OWNER.password, totp: byCode.recoveryCodes[0] });
    });

    it("turns off again, but only with the current password or a current code", async () => {
      // An unlocked browser alone is not enough.
      const nothing = await failure(owner.api.auth.mfaRemove({}));
      expect(nothing.status).toBe(400);
      expect(nothing.code).toBe("validation_failed");
      expect(nothing.fields.currentPassword).toMatch(/\S/);
      const wrongPassword = await failure(owner.api.auth.mfaRemove({ currentPassword: "not-my-password" }));
      expect(wrongPassword.status).toBe(400);
      expect(wrongPassword.fields.currentPassword).toMatch(/\S/);
      const wrongCode = await failure(owner.api.auth.mfaRemove({ code: "000000" }));
      expect(wrongCode.status).toBe(400);
      expect(wrongCode.fields.code).toMatch(/\S/);
      expect((await owner.api.auth.me()).admin.mfaEnabled).toBe(true);

      expect(await owner.api.auth.mfaRemove({ currentPassword: OWNER.password })).toEqual({ ok: true });
      expect((await owner.api.auth.me()).admin.mfaEnabled).toBe(false);
      await browser(stack).api.auth.login({ email: OWNER.email, password: OWNER.password });
    });
  });

  describe("API tokens", () => {
    it("creates a token whose value is returned once, lists without it, and deletes it", async () => {
      // A token can do whatever its administrator can, so the password is asked for again.
      const noPassword = await failure(owner.api.tokens.create({ name: "Billing system", currentPassword: "" }));
      expect(noPassword.status).toBe(400);
      expect(noPassword.fields.currentPassword).toMatch(/\S/);
      const wrongPassword = await failure(owner.api.tokens.create({ name: "Billing system", currentPassword: "not-my-password" }));
      expect(wrongPassword.status).toBe(400);
      expect(wrongPassword.fields.currentPassword).toMatch(/\S/);
      expect((await owner.api.tokens.list()).total).toBe(0);

      const created = await owner.api.tokens.create({ name: "Billing system", currentPassword: OWNER.password });
      expectShape(created, [...API_TOKEN, "token"]);
      expect(created.token).toMatch(/^rexo_/);
      expect(created.token.startsWith(created.prefix)).toBe(true);
      expect(created).toMatchObject({ name: "Billing system", lastUsedAt: null, expiresAt: null });

      const expiring = await owner.api.tokens.create({
        name: "Short lived",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        currentPassword: OWNER.password,
      });
      expect(expiring.expiresAt).toMatch(ISO);
      const past = await failure(
        owner.api.tokens.create({ name: "Too late", expiresAt: new Date(Date.now() - 1000).toISOString(), currentPassword: OWNER.password }),
      );
      expect(past.fields.expiresAt).toMatch(/\S/);

      const list = await owner.api.tokens.list({ page: 1, pageSize: 10 });
      expectPage(list);
      expect(list.total).toBe(2);
      for (const item of list.items) expectShape(item, API_TOKEN);
      expect(JSON.stringify(list)).not.toContain(created.token);
      expect((await owner.api.tokens.list({ q: "billing" })).items.map((t) => t.id)).toEqual([created.id]);

      // The value works as a bearer token, with the owner's access.
      const asScript = await fetch(`${stack.apiUrl}/domains`, { headers: { Authorization: `Bearer ${created.token}` } });
      expect(asScript.status).toBe(200);

      expect(await owner.api.tokens.remove(created.id)).toEqual({ ok: true });
      expect(await owner.api.tokens.remove(expiring.id)).toEqual({ ok: true });
      const gone = await fetch(`${stack.apiUrl}/domains`, { headers: { Authorization: `Bearer ${created.token}` } });
      expect(gone.status).toBe(401);
    });

    it("lets the owner see and revoke another administrator's tokens, and a password reset deletes the rest", async () => {
      const bearer = (token: string) => fetch(`${stack.apiUrl}/domains`, { headers: { Authorization: `Bearer ${token}` } });
      const priya = browser(stack);
      await priya.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });
      const first = await priya.api.tokens.create({ name: "Priya script", currentPassword: ORG_ADMIN.password });
      const second = await priya.api.tokens.create({ name: "Priya backup", currentPassword: ORG_ADMIN.password });

      const theirs = await owner.api.admins.tokens(orgAdmin.id, { page: 1, pageSize: 10 });
      expectPage(theirs);
      expect(theirs.items.map((t) => t.name).sort()).toEqual(["Priya backup", "Priya script"]);
      for (const item of theirs.items) expectShape(item, API_TOKEN);
      expect(JSON.stringify(theirs)).not.toContain(first.token);
      expect((await owner.api.admins.tokens(orgAdmin.id, { q: "backup" })).items.map((t) => t.id)).toEqual([second.id]);

      // An organisation administrator cannot reach the owner's tokens.
      const ownerId = (await owner.api.auth.me()).admin.id;
      expect((await failure(priya.api.admins.tokens(ownerId))).status).toBe(404);
      // A token is revoked only through the administrator it belongs to.
      expect((await failure(owner.api.admins.removeToken(ownerId, first.id))).status).toBe(404);

      expect(await owner.api.admins.removeToken(orgAdmin.id, first.id)).toEqual({ ok: true });
      expect((await bearer(first.token)).status).toBe(401);
      expect((await failure(owner.api.admins.removeToken(orgAdmin.id, first.id))).status).toBe(404);
      expect((await bearer(second.token)).status).toBe(200);

      // Someone else setting a new password ends their sessions and deletes their tokens.
      await owner.api.admins.update(orgAdmin.id, { password: "a-reset-password-999" });
      expect((await owner.api.admins.tokens(orgAdmin.id)).total).toBe(0);
      expect((await bearer(second.token)).status).toBe(401);
      expect((await failure(priya.api.auth.me())).status).toBe(401);
      await owner.api.admins.update(orgAdmin.id, { password: ORG_ADMIN.password });
    });
  });

  describe("mail queue, services, audit log and statistics", () => {
    it("lists the queue in the API's own shape, and retries, deletes and flushes", async () => {
      const empty = await owner.api.queue.list();
      expectPage(empty);
      expect(empty).toMatchObject({ items: [], total: 0 });

      const now = Math.floor(Date.now() / 1000);
      stack.queue.messages = [
        {
          queue_name: "deferred",
          queue_id: "4F9D21A03C7",
          arrival_time: now - 5400,
          message_size: 48213,
          sender: "hana@example.org",
          recipients: [{ address: "buyer@example.net", delay_reason: "connect to mx.example.net[203.0.113.25]:25: Connection timed out" }],
        },
        { queue_name: "active", queue_id: "A02B6F4490E", arrival_time: now - 20, message_size: 910, sender: "omar@example.org", recipients: [{ address: "print@example.net" }] },
      ];
      const list = await owner.api.queue.list({ page: 1, pageSize: 10 });
      expect(list.total).toBe(2);
      // Oldest first.
      expect(list.items.map((item) => item.id)).toEqual(["4F9D21A03C7", "A02B6F4490E"]);
      for (const item of list.items) {
        expectShape(item, ["id", "queueName", "sender", "recipients", "size", "arrivedAt", "reason"]);
        for (const recipient of item.recipients) expectShape(recipient, ["address", "delayReason"]);
      }
      expect(list.items[0]).toMatchObject({
        queueName: "deferred",
        sender: "hana@example.org",
        size: 48213,
        reason: "connect to mx.example.net[203.0.113.25]:25: Connection timed out",
        recipients: [{ address: "buyer@example.net", delayReason: "connect to mx.example.net[203.0.113.25]:25: Connection timed out" }],
      });
      expect(list.items[0].arrivedAt).toMatch(ISO);
      expect(list.items[1]).toMatchObject({ reason: null, recipients: [{ address: "print@example.net", delayReason: null }] });
      expect((await owner.api.queue.list({ q: "omar" })).items.map((item) => item.id)).toEqual(["A02B6F4490E"]);

      expect((await owner.api.overview()).queueSize).toBe(2);
      expect(await owner.api.queue.retry("4F9D21A03C7")).toEqual({ ok: true });
      expect(await owner.api.queue.remove("A02B6F4490E")).toEqual({ ok: true });
      expect((await failure(owner.api.queue.remove("A02B6F4490E"))).status).toBe(404);
      expect((await failure(owner.api.queue.retry("not-an-id"))).status).toBe(404);
      expect(await owner.api.queue.flush()).toEqual({ ok: true });
      expect(stack.queue.flushed).toBe(1);
    });

    it("says so when Postfix cannot be reached, without looking like the API is down", async () => {
      await stack.queue.stop();
      const error = await failure(owner.api.queue.list());
      expect(error.status).toBe(502);
      expect(error.code).toBe("queue_unavailable");
      // The panel shows the API's sentence, not its "cannot reach the server" screen.
      expect(error.isUnavailable).toBe(false);
      expect((await owner.api.overview()).queueSize).toBeNull();
      await stack.queue.start();
      expect((await owner.api.queue.list()).total).toBe(1);
    });

    it("lists every service with its state", async () => {
      const services = await owner.api.services();
      expect(services.map((s) => s.name)).toEqual(["postgres", "redis", "postfix", "dovecot", "rspamd", "clamav"]);
      for (const service of services) {
        expectShape(service, ["name", "status", "state", "detail", "checkedAt"]);
        expect(["up", "down"]).toContain(service.status);
        expect(["up", "down", "disabled"]).toContain(service.state);
        expect(service.detail).toMatch(/\S/);
        expect(service.checkedAt).toMatch(ISO);
      }
      const state = Object.fromEntries(services.map((s) => [s.name, s.status]));
      // The database and Redis are real here; the mail services are not running.
      expect(state).toMatchObject({ postgres: "up", redis: "up", postfix: "down", dovecot: "down", rspamd: "down", clamav: "down" });
      // The virus scanner is switched off on this server, which is not the same as down.
      const running = Object.fromEntries(services.map((s) => [s.name, s.state]));
      expect(running).toMatchObject({ postgres: "up", postfix: "down", clamav: "disabled" });
    });

    it("lists the audit log with the filters the panel offers", async () => {
      const all = await owner.api.audit({ page: 1, pageSize: 100 });
      expectPage(all);
      expect(all.total).toBeGreaterThan(20);
      for (const event of all.items) {
        expectShape(event, ["id", "at", "actor", "actorId", "action", "target", "targetType", "targetId", "organizationId", "ip"]);
        expect(event.actor).toBeTypeOf("string");
        expect(event.target).toBeTypeOf("string");
        expect(event.at).toMatch(ISO);
      }
      // Newest first.
      expect(all.items.map((e) => e.at)).toEqual([...all.items.map((e) => e.at)].sort().reverse());

      // Every group the panel's "Kind of change" filter offers is accepted, and matches only its own actions.
      for (const group of ["auth", "mailbox", "alias", "domain", "organization", "admin", "api_token", "queue", "setup"]) {
        const page = await owner.api.audit({ action: `${group}.*`, pageSize: 100 });
        expect(page.total, `events in ${group}.*`).toBeGreaterThan(0);
        expect(page.items.every((e) => e.action.startsWith(`${group}.`))).toBe(true);
      }
      const exact = await owner.api.audit({ action: "mailbox.create" });
      expect(exact.total).toBe(3);
      expect(exact.items[0]).toMatchObject({ actor: OWNER.email, action: "mailbox.create", targetType: "mailbox", organizationId: firstOrg.id });

      const recent = await owner.api.audit({ from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() });
      expect(recent.total).toBe(all.total);
      expect((await owner.api.audit({ to: new Date(Date.now() - 3_600_000).toISOString() })).total).toBe(0);
      expect((await owner.api.audit({ q: "hana@example.org" })).total).toBeGreaterThan(0);

      const badAction = await failure(owner.api.audit({ action: "Not An Action" }));
      expect(badAction.status).toBe(400);
      expect(badAction.fields.action).toMatch(/\S/);
      const backwards = await failure(owner.api.audit({ from: new Date().toISOString(), to: new Date(Date.now() - 1000).toISOString() }));
      expect(backwards.fields.from).toMatch(/\S/);
    });

    it("gives the dashboard its totals", async () => {
      const overview = await owner.api.overview();
      expectShape(overview, ["organizationId", "organizations", "domains", "mailboxes", "storageUsedMb", "usageUpdatedAt", "queueSize"]);
      expect(overview).toMatchObject({ organizationId: null, organizations: 2, domains: 1, mailboxes: 3, storageUsedMb: 1.5, queueSize: 1 });
      // One organisation: its own domains, mailboxes and storage; the queue stays the whole server's.
      const first = await owner.api.overview({ organizationId: firstOrg.id });
      expect(first).toMatchObject({ organizationId: firstOrg.id, organizations: 1, domains: 1, mailboxes: 3, storageUsedMb: 1.5, queueSize: 1 });
      const second = await owner.api.overview({ organizationId: secondOrg.id });
      expect(second).toMatchObject({ organizationId: secondOrg.id, organizations: 1, domains: 0, mailboxes: 0, queueSize: 1 });
      expect((await failure(owner.api.overview({ organizationId: "not-a-uuid" }))).status).toBe(400);
    });
  });

  // --- delivery ---
  describe("message trace", () => {
    const TRACE_MESSAGE = ["id", "queueId", "messageId", "sender", "login", "organizationId", "domainId", "firstAt", "lastAt", "recipients", "tracking"];
    const TRACE_RECIPIENT = ["address", "origAddress", "state", "at", "reason", "local"];
    const DELIVERY_EVENT = ["id", "status", "at", "dsn", "detail", "relay", "reason"];

    /** Reports results the way the delivery agent in the Postfix container does. */
    async function ingest(events: Record<string, unknown>[]): Promise<Response> {
      return fetch(`${stack.apiUrl}/internal/delivery/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${QUEUE_AGENT_TOKEN}` },
        body: JSON.stringify({ events }),
      });
    }

    it("lists messages Postfix handled, in the shapes the panel expects, and finds them by every field", async () => {
      const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
      const common = { queueId: "7C0FFEE123", messageId: "contract-1@example.org", sender: mailbox.address, login: mailbox.address };
      const res = await ingest([
        { key: "c".repeat(64), ...common, recipient: "buyer@example.net", status: "deferred", dsn: "4.4.1", detail: "connect to mx.example.net[203.0.113.25]:25: Connection timed out", relay: "none", at: at(20) },
        { key: "d".repeat(64), ...common, recipient: "buyer@example.net", status: "sent", dsn: "2.0.0", detail: "250 2.0.0 OK", relay: "mx.example.net[203.0.113.25]:25", at: at(5) },
        { key: "e".repeat(64), ...common, recipient: "nobody@example.net", status: "bounced", dsn: "5.1.1", detail: "550 5.1.1 User unknown", relay: "mx.example.net[203.0.113.25]:25", at: at(5) },
      ]);
      expect(res.status).toBe(200);

      const list = await owner.api.delivery.messages({ queueId: "7C0FFEE123" });
      expectPage(list);
      expect(list.total).toBe(1);
      const summary = list.items[0];
      expectShape(summary, TRACE_MESSAGE);
      for (const recipient of summary.recipients) expectShape(recipient, TRACE_RECIPIENT);
      expect(summary).toMatchObject({ messageId: "contract-1@example.org", sender: mailbox.address, organizationId: firstOrg.id, domainId: domain.id });
      expect(summary.firstAt).toMatch(ISO);
      expect(summary.tracking).toBeNull();
      expect(summary.recipients.map((r) => [r.address, r.state])).toEqual([
        ["buyer@example.net", "delivered"],
        ["nobody@example.net", "bounced"],
      ]);

      expect((await owner.api.delivery.messages({ messageId: "<contract-1@example.org>" })).total).toBe(1);
      expect((await owner.api.delivery.messages({ recipient: "nobody@" })).total).toBe(1);
      expect((await owner.api.delivery.messages({ sender: mailbox.address })).total).toBe(1);
      expect((await owner.api.delivery.messages({ organizationId: secondOrg.id })).total).toBe(0);
      expect((await owner.api.delivery.messages({ from: at(1) })).total).toBe(0);
      const bad = await failure(owner.api.delivery.messages({ queueId: "not hex" }));
      expect(bad.status).toBe(400);
      expect(bad.fields.queueId).toMatch(/\S/);

      const detail = await owner.api.delivery.message(summary.id);
      expectShape(detail, TRACE_MESSAGE);
      const buyer = detail.recipients.find((r) => r.address === "buyer@example.net");
      expect(buyer).toBeDefined();
      expectShape(buyer, [...TRACE_RECIPIENT, "events"]);
      for (const event of buyer!.events) expectShape(event, DELIVERY_EVENT);
      expect(buyer!.events.map((e) => e.status)).toEqual(["deferred", "sent"]);
      expect(buyer!.events[0].reason).toMatch(/could not be reached/);
      expect((await failure(owner.api.delivery.message("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
      expect((await failure(browser(stack).api.delivery.messages())).status).toBe(401);
    });

    it("reads and changes the server-wide delivery settings", async () => {
      const settings = await owner.api.delivery.settings();
      expectShape(settings, ["retentionDays", "readSignalAllowed", "clickTrackingAllowed"]);
      expect(settings).toEqual({ retentionDays: 30, readSignalAllowed: true, clickTrackingAllowed: true });
      expect(await owner.api.delivery.updateSettings({ retentionDays: 14, readSignalAllowed: false, clickTrackingAllowed: false })).toEqual({
        retentionDays: 14,
        readSignalAllowed: false,
        clickTrackingAllowed: false,
      });
      const bad = await failure(owner.api.delivery.updateSettings({ retentionDays: 0 }));
      expect(bad.fields.retentionDays).toMatch(/\S/);
      expect(await owner.api.delivery.updateSettings({ retentionDays: 30, readSignalAllowed: true, clickTrackingAllowed: true })).toEqual(settings);
    });

    // tracking
    it("shows open and click counts on the trace of a message its sender tracked", async () => {
      const asMailbox = { "Content-Type": "application/json", "X-Rexo-Internal-Token": INTERNAL_TOKEN, "X-Rexo-Mailbox": mailbox.address };
      const registered = await fetch(`${stack.apiUrl}/internal/tracking/messages`, {
        method: "POST",
        headers: asMailbox,
        body: JSON.stringify({ messageId: "<contract-tracked@example.org>", opens: true, clicks: true, links: ["https://example.net/offer"] }),
      });
      expect(registered.status).toBe(201);
      const { openUrl, links } = (await registered.json()) as { openUrl: string; links: string[] };
      // Caddy passes /t/... on to the API as /api/v1/t/...
      const pixel = await fetch(`${stack.apiUrl}${new URL(openUrl).pathname}`);
      expect(pixel.headers.get("content-type")).toBe("image/gif");
      const click = await fetch(`${stack.apiUrl}${new URL(links[0]).pathname}`, { redirect: "manual" });
      expect(click.status).toBe(302);
      expect(click.headers.get("location")).toBe("https://example.net/offer");
      const res = await ingest([
        { key: "f".repeat(64), queueId: "7C0FFEE456", messageId: "contract-tracked@example.org", sender: mailbox.address, login: mailbox.address, recipient: "buyer@example.net", status: "sent", dsn: "2.0.0", detail: "250 2.0.0 OK", relay: "mx.example.net[203.0.113.25]:25" },
      ]);
      expect(res.status).toBe(200);
      // Opens and clicks are recorded in the background.
      let tracking: TraceMessageSummary["tracking"] = null;
      for (let i = 0; i < 50 && !(tracking?.opens === 1 && tracking.clicks === 1); i++) {
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, 100));
        tracking = (await owner.api.delivery.messages({ queueId: "7C0FFEE456" })).items[0]?.tracking ?? null;
      }
      expectShape(tracking, ["opens", "uniqueOpens", "clicks"]);
      expect(tracking).toEqual({ opens: 1, uniqueOpens: 1, clicks: 1 });
      const list = await owner.api.delivery.messages({ queueId: "7C0FFEE456" });
      expect((await owner.api.delivery.message(list.items[0].id)).tracking).toEqual({ opens: 1, uniqueOpens: 1, clicks: 1 });
    });
  });

  // identity: passkeys, app passwords, webhooks, single sign-on.
  describe("identity", () => {
    const PASSKEY = ["id", "name", "createdAt", "lastUsedAt", "deviceType", "backedUp"];
    const WEBHOOK = [
      "id",
      "organizationId",
      "url",
      "description",
      "eventTypes",
      "enabled",
      "disabledReason",
      "disabledAt",
      "consecutiveFailures",
      "secretLast4",
      "createdAt",
      "updatedAt",
    ];
    const SSO_PROVIDER = ["id", "kind", "name", "enabled", "createdAt", "updatedAt", "oidc", "ldap", "autoProvision"];
    let priya: Browser;

    beforeAll(async () => {
      priya = browser(stack);
      await priya.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });
    });

    it("lists passkeys and starts adding one", async () => {
      const list = await owner.api.passkeys.list();
      expectShape(list, ["items"]);
      for (const item of list.items) expectShape(item, PASSKEY);
      const options = await owner.api.passkeys.registrationOptions();
      expect(options.rp.id).toBe("mail.example.org");
      expect(options.challenge).toMatch(/\S/);
      const challenge = await owner.api.passkeys.loginOptions();
      expectShape(challenge, ["challengeId", "options"]);
      expect(challenge.options.userVerification).toBe("required");
      const missing = await failure(owner.api.passkeys.remove("00000000-0000-4000-8000-000000000000", { currentPassword: OWNER.password }));
      expect(missing.status).toBe(404);
      const refused = await failure(
        owner.api.passkeys.login({ challengeId: challenge.challengeId, response: { id: "x" } as never }),
      );
      expect(refused.code).toBe("invalid_passkey");
    });

    it("lists and guards a mailbox's app passwords, and sets the organisation option", async () => {
      const list = await owner.api.appPasswords.list(mailbox.id);
      expectShape(list, ["items"]);
      expect(list.items).toEqual([]);
      const missing = await failure(owner.api.appPasswords.remove(mailbox.id, "00000000-0000-4000-8000-000000000000"));
      expect(missing.status).toBe(404);

      const current = await owner.api.organizationIdentity.get(firstOrg.id);
      expectShape(current, ["organizationId", "requireAppPasswords"]);
      expect(current).toEqual({ organizationId: firstOrg.id, requireAppPasswords: false });
      expect(await priya.api.organizationIdentity.update(firstOrg.id, { requireAppPasswords: true })).toEqual({
        organizationId: firstOrg.id,
        requireAppPasswords: true,
      });
      expect((await owner.api.organizationIdentity.update(firstOrg.id, { requireAppPasswords: false })).requireAppPasswords).toBe(false);
      expect((await failure(priya.api.organizationIdentity.get(secondOrg.id))).status).toBe(404);
    });

    it("creates, changes and removes a webhook, with the secret shown once", async () => {
      const types = await owner.api.webhooks.eventTypes();
      expectShape(types, ["items"]);
      expect(types.items.map((t) => t.type)).toContain("domain.*");

      const blocked = await failure(owner.api.webhooks.create({ organizationId: firstOrg.id, url: "https://127.0.0.1/hook", eventTypes: ["*"] }));
      expect(blocked.status).toBe(400);
      expect(blocked.fields.url).toMatch(/private or local/);

      // A public address that never receives anything here: no event below is a backup event.
      const created = await priya.api.webhooks.create({
        organizationId: firstOrg.id,
        url: "https://192.0.43.10/rexo",
        description: "Backups to the office",
        eventTypes: ["backup.*"],
      });
      expectShape(created, [...WEBHOOK, "secret"]);
      expect(created.secret).toMatch(/^whsec_/);
      const got = await owner.api.webhooks.get(created.id);
      expectShape(got, WEBHOOK);

      const page = await priya.api.webhooks.list();
      expectPage(page);
      expect(page.items.map((w) => w.id)).toEqual([created.id]);
      const serverWide = await failure(priya.api.webhooks.create({ url: "https://192.0.43.10/all", eventTypes: ["*"] }));
      expect(serverWide.status).toBe(403);

      const off = await priya.api.webhooks.update(created.id, { enabled: false, description: "Paused" });
      expect(off).toMatchObject({ enabled: false, description: "Paused" });
      const rotated = await priya.api.webhooks.rotateSecret(created.id);
      expectShape(rotated, ["secret"]);
      expect(rotated.secret.slice(-4)).toBe((await owner.api.webhooks.get(created.id)).secretLast4);
      const deliveries = await priya.api.webhooks.deliveries(created.id, { status: "failed" });
      expectPage(deliveries);
      expect((await failure(priya.api.webhooks.resend(created.id, "00000000-0000-4000-8000-000000000000"))).status).toBe(409);
      expect(await priya.api.webhooks.remove(created.id)).toEqual({ ok: true });
    });

    it("lets only the owner set up single sign-on, and never returns secrets", async () => {
      const pub = await browser(stack).api.sso.publicInfo();
      expect(pub).toEqual({ providers: [], requireSso: false });
      expect((await failure(priya.api.sso.providers())).status).toBe(403);

      const provider = await owner.api.sso.createProvider({
        kind: "ldap",
        name: "Office directory",
        ldap: {
          url: "ldaps://ldap.example.com",
          bindDn: "cn=rexo,dc=example,dc=com",
          bindPassword: "directory-secret",
          baseDn: "ou=people,dc=example,dc=com",
          groupMappings: [{ group: "cn=admins,dc=example,dc=com", organizationId: firstOrg.id }],
        },
      });
      expectShape(provider, SSO_PROVIDER);
      expect(provider.ldap).toMatchObject({ bindPasswordSet: true, bindPasswordLast4: "cret", userFilter: "(|(uid={username})(mail={username}))" });
      expect(JSON.stringify(provider)).not.toContain("directory-secret");

      const invalid = await failure(owner.api.sso.createProvider({ kind: "oidc", name: "Staff", oidc: { issuer: "http://idp.example.com", clientId: "rexo" } }));
      expect(invalid.fields["oidc.issuer"]).toMatch(/https/);

      const settings = await owner.api.sso.settings();
      expectShape(settings, ["requireSso", "breakGlassAdminIds"]);
      const noProvider = await failure(owner.api.sso.updateSettings({ requireSso: true, breakGlassAdminIds: [] }));
      expect(noProvider.status).toBe(400);
      const renamed = await owner.api.sso.updateProvider(provider.id, { name: "Directory" });
      expect(renamed.name).toBe("Directory");
      expect((await owner.api.sso.providers()).items.map((p) => p.id)).toEqual([provider.id]);
      expect(await owner.api.sso.removeProvider(provider.id)).toEqual({ ok: true });
    });
  });

  // --- AI drafting ---
  describe("AI drafting", () => {
    const KEY = "sk-contract-key-0123456789-LAST";
    let stub: Server;
    let stubUrl = "";
    let providerId = "";

    beforeAll(async () => {
      // Stands in for a self-hosted OpenAI-compatible server; no real provider is ever called.
      stub = createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.headers.authorization !== `Bearer ${KEY}`) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: { message: "bad key" } }));
          return;
        }
        if (req.url === "/v1/models") {
          res.end(JSON.stringify({ object: "list", data: [{ id: "llama3.1:8b" }, { id: "qwen3:8b" }] }));
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      });
      await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
      stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}/v1`;
    });
    afterAll(async () => {
      if (!stub) return;
      stub.closeAllConnections();
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    });

    it("lists the supported providers with suggestions", async () => {
      const catalog = await owner.api.ai.catalog();
      expectShape(catalog, ["items"]);
      expect(catalog.items).toHaveLength(11);
      for (const item of catalog.items) {
        expectShape(item, ["kind", "label", "needsBaseUrl", "needsKey", "listsModels", "selfHosted", "suggestions", "docsUrl", "baseUrlHelp", "modelHelp"]);
      }
      expect(catalog.items.find((i) => i.kind === "anthropic")?.suggestions[0]).toBe("claude-opus-5-5");
    });

    it("adds a provider whose key is never returned, tests it and lists its models", async () => {
      const provider = await owner.api.ai.providers.create({ kind: "openai_compatible", name: "Office server", apiKey: KEY, baseUrl: stubUrl });
      expectShape(provider, AI_PROVIDER);
      expect(provider).toMatchObject({ organizationId: null, keySet: true, keyLast4: "LAST", canManage: true, selfHosted: true, domainsUsing: 0 });
      expect(JSON.stringify(provider)).not.toContain(KEY);
      providerId = provider.id;

      const list = await owner.api.ai.providers.list();
      expectShape(list, ["items"]);
      expect(list.items.map((p) => p.id)).toEqual([providerId]);

      const test = await owner.api.ai.providers.test(providerId);
      expectShape(test, ["ok", "code", "message", "models"]);
      expect(test).toMatchObject({ ok: true, code: null, models: ["llama3.1:8b", "qwen3:8b"] });

      const models = await owner.api.ai.providers.models(providerId);
      expectShape(models, ["live", "models", "suggestions", "message"]);
      expect(models).toMatchObject({ live: true, models: ["llama3.1:8b", "qwen3:8b"], message: null });

      const changed = await owner.api.ai.providers.update(providerId, { apiKey: "sk-wrong-key-0000" });
      expect(changed.keyLast4).toBe("0000");
      expect(await owner.api.ai.providers.test(providerId)).toMatchObject({ ok: false, code: "bad_key" });
      await owner.api.ai.providers.update(providerId, { apiKey: KEY });

      const refused = await failure(owner.api.ai.providers.create({ kind: "openai", name: "No key" }));
      expect(refused.status).toBe(400);
      expect(refused.fields.apiKey).toMatch(/\S/);
    });

    it("switches a domain on with a provider and model, and keeps tone, saved answers and examples", async () => {
      const off = await owner.api.ai.domains.get(domain.id);
      expectShape(off, AI_DOMAIN);
      expect(off).toMatchObject({ enabled: false, providerId: null, provider: null, updatedAt: null, canManage: true });

      const noModel = await failure(owner.api.ai.domains.update(domain.id, { enabled: true, providerId }));
      expect(noModel.fields.model).toMatch(/\S/);

      const on = await owner.api.ai.domains.update(domain.id, { enabled: true, providerId, model: "llama3.1:8b", tone: "Warm and brief.", signature: "Best,\nThe team" });
      expectShape(on, AI_DOMAIN);
      expectShape(on.provider, ["id", "name", "kind", "label", "selfHosted"]);
      expect(on).toMatchObject({ enabled: true, model: "llama3.1:8b", tone: "Warm and brief.", learnFromSent: false, learnFromSentCount: 10 });

      const page = await owner.api.ai.domains.list({ pageSize: 100 });
      expectPage(page);
      expect(page.items.map((d) => [d.domainName, d.enabled])).toEqual([["example.org", true]]);

      const answer = await owner.api.ai.savedAnswers.create(domain.id, { title: "Opening hours", body: "Monday to Friday, 9 to 5." });
      expectShape(answer, ["id", "domainId", "title", "body", "createdAt", "updatedAt"]);
      expect((await owner.api.ai.savedAnswers.update(answer.id, { body: "Monday to Friday, 9 to 6." })).body).toBe("Monday to Friday, 9 to 6.");
      expect((await owner.api.ai.savedAnswers.list(domain.id)).items).toHaveLength(1);

      const example = await owner.api.ai.examples.create(domain.id, { incoming: "Do you ship abroad?", reply: "Yes, to most countries." });
      expectShape(example, ["id", "domainId", "incoming", "reply", "createdAt", "updatedAt"]);
      expect((await owner.api.ai.examples.update(example.id, { reply: "Yes, to most of Europe." })).reply).toBe("Yes, to most of Europe.");
      expect(await owner.api.ai.examples.remove(example.id)).toEqual({ ok: true });
      expect((await owner.api.ai.domains.get(domain.id)).counts).toEqual({ savedAnswers: 1, examples: 0 });
    });

    it("keeps an organisation administrator to their own organisation's settings", async () => {
      const priya = browser(stack);
      await priya.api.auth.login({ email: ORG_ADMIN.email, password: ORG_ADMIN.password });
      const seen = await priya.api.ai.providers.list();
      expect(seen.items.find((p) => p.id === providerId)).toMatchObject({ canManage: false, keyLast4: null, baseUrl: null });
      expect((await failure(priya.api.ai.providers.update(providerId, { name: "Mine" }))).status).toBe(404);
      const own = await priya.api.ai.providers.create({ kind: "anthropic", name: "Our Claude", apiKey: "sk-ant-contract-9999" });
      expect(own.organizationId).toBe(firstOrg.id);
      const local = await failure(priya.api.ai.providers.create({ kind: "openai_compatible", name: "Local", baseUrl: stubUrl }));
      expect(local.fields.baseUrl).toMatch(/\S/);
      expect((await failure(priya.api.ai.limits.setDefault({ monthlyRequests: 1 }))).status).toBe(403);
      expect(await priya.api.ai.providers.remove(own.id)).toEqual({ ok: true });
    });

    it("reports limits and usage, and the owner changes limits", async () => {
      const limits = await owner.api.ai.limits.get();
      expectShape(limits, ["default", "organizations"]);
      expectShape(limits.default, ["monthlyRequests", "monthlyTokens"]);
      for (const org of limits.organizations) expectShape(org, ["organizationId", "organizationName", "monthlyRequests", "monthlyTokens", "usesDefault"]);

      const changed = await owner.api.ai.limits.setForOrganization(firstOrg.id, { monthlyRequests: 50, monthlyTokens: null });
      expect(changed.organizations.find((o) => o.organizationId === firstOrg.id)).toMatchObject({ monthlyRequests: 50, monthlyTokens: null, usesDefault: false });
      const back = await owner.api.ai.limits.setForOrganization(firstOrg.id, { useDefault: true });
      expect(back.organizations.find((o) => o.organizationId === firstOrg.id)?.usesDefault).toBe(true);
      expect((await owner.api.ai.limits.setDefault({ monthlyTokens: 3_000_000 })).default.monthlyTokens).toBe(3_000_000);

      const usage = await owner.api.ai.usage();
      expectShape(usage, ["month", "organizations"]);
      expect(usage.month).toMatch(/^\d{4}-\d{2}$/);
      const first = usage.organizations.find((o) => o.organizationId === firstOrg.id);
      expectShape(first, ["organizationId", "organizationName", "limits", "totals", "domains"]);
      expectShape(first?.totals, ["requests", "failedRequests", "inputTokens", "outputTokens"]);
      expect(first?.totals.requests).toBe(0);
      expect((await failure(owner.api.ai.usage({ month: "2026-13" }))).status).toBe(400);
    });

    it("switches AI off on the domain when its provider is deleted, and audits every change", async () => {
      expect(await owner.api.ai.providers.remove(providerId)).toEqual({ ok: true });
      expect(await owner.api.ai.domains.get(domain.id)).toMatchObject({ enabled: false, providerId: null });
      const audit = await owner.api.audit({ action: "ai.*", pageSize: 100 });
      expect(new Set(audit.items.map((e) => e.action))).toEqual(
        new Set([
          "ai.provider.create",
          "ai.provider.update",
          "ai.provider.delete",
          "ai.domain.update",
          "ai.saved_answer.create",
          "ai.saved_answer.update",
          "ai.example.create",
          "ai.example.update",
          "ai.example.delete",
          "ai.limits.update",
        ]),
      );
    });
  });

  describe("deleting", () => {
    it("deletes a mailbox and takes it out of the aliases that pointed at it", async () => {
      const deleted = await owner.api.mailboxes.remove(mailbox.id);
      expectShape(deleted, ["ok", "mailKeptOnDisk", "maildir", "message"]);
      // The mailbox goes; its mail does not, and the answer says where it still is.
      // The folder is named after ids that are never used again, so a new mailbox with this address starts empty.
      expect(deleted).toMatchObject({ ok: true, mailKeptOnDisk: true, maildir: `${domain.id}/${mailbox.id}/` });
      expect(deleted.message).toContain(`/var/vmail/${domain.id}/${mailbox.id}/`);
      expect((await failure(owner.api.mailboxes.get(mailbox.id))).status).toBe(404);
      const remaining = (await owner.api.aliases.list({ domainId: domain.id })).items;
      expect(remaining.map((a) => [a.source, a.destinations])).toEqual([["sales@example.org", ["omar@example.org"]]]);
    });

    it("refuses to delete a domain that still has mailboxes or aliases unless forced", async () => {
      const refused = await failure(owner.api.domains.remove(domain.id));
      expect(refused.status).toBe(409);
      expect(refused.code).toBe("domain_not_empty");
      expect(refused.message).toMatch(/2 mailbox/);

      const withDomain = await failure(owner.api.organizations.remove(firstOrg.id));
      expect(withDomain.status).toBe(409);
      expect(withDomain.code).toBe("organization_not_empty");

      const deleted = await owner.api.domains.remove(domain.id, { force: true });
      expectShape(deleted, ["ok", "mailKeptOnDisk", "maildir", "mailboxesDeleted", "message"]);
      expect(deleted).toMatchObject({ ok: true, mailKeptOnDisk: true, maildir: `${domain.id}/`, mailboxesDeleted: 2 });
      expect(deleted.message).toContain(`/var/vmail/${domain.id}/`);
      expect((await owner.api.mailboxes.list()).total).toBe(0);
      expect((await owner.api.aliases.list()).total).toBe(0);
    });

    it("deletes an organisation once it is empty", async () => {
      expect(await owner.api.organizations.remove(secondOrg.id)).toEqual({ ok: true });
      expect((await owner.api.organizations.list()).items.map((o) => o.id)).toEqual([firstOrg.id]);
    });

    it("signs out, after which a call reports that the session has ended", async () => {
      expect(await owner.api.auth.logout()).toEqual({ ok: true });
      const error = await failure(owner.api.domains.list());
      expect(error.status).toBe(401);
      expect(owner.signedOut()).toBe(1);
    });
  });
});

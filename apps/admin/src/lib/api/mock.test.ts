/**
 * Runs the real client module against the mock API over HTTP, with a small
 * cookie jar standing in for the browser. This checks that the client and
 * the mock agree with each other and with the contract's conventions. It
 * cannot prove the real API matches: that needs the real API.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_OWNER, MOCK_SETUP_TOKEN, startMock, totp } from "../../../mock/server.mjs";
import { ApiError, createHttp } from "./client";
import { createApi, type Api } from "./index";

interface Browser {
  api: Api;
  cookies: Map<string, string>;
  /** Number of times the client reported that the session ended. */
  signedOut: () => number;
}

function browser(baseUrl: string): Browser {
  const cookies = new Map<string, string>();
  let signedOut = 0;
  const jarFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookies.size) headers.set("Cookie", [...cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(input, { ...init, headers, credentials: undefined });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(";");
      const [name, value] = pair.split("=");
      if (!value || attributes.some((a) => a.trim().toLowerCase() === "max-age=0")) cookies.delete(name.trim());
      else cookies.set(name.trim(), value.trim());
    }
    return response;
  }) as typeof fetch;
  const http = createHttp({
    baseUrl: `${baseUrl}/api/v1`,
    fetch: jarFetch,
    // HttpOnly cookies are invisible to page scripts, as in a real browser.
    getCookies: () => [...cookies].filter(([k]) => k !== "rexo_session").map(([k, v]) => `${k}=${v}`).join("; "),
    onUnauthorized: () => {
      signedOut += 1;
    },
  });
  return { api: createApi(http), cookies, signedOut: () => signedOut };
}

const failure = async (promise: Promise<unknown>): Promise<ApiError> => {
  const result = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  expect(result).toBeInstanceOf(ApiError);
  return result as ApiError;
};

describe("client against the mock API", () => {
  let mock: { url: string; close: () => Promise<unknown> };
  beforeAll(async () => {
    mock = await startMock();
  });
  afterAll(async () => {
    await mock.close();
  });

  it("reports that a seeded server needs no setup and that nobody is signed in", async () => {
    const { api, signedOut } = browser(mock.url);
    expect(await api.setup.status()).toEqual({ needsSetup: false });
    const error = await failure(api.auth.me());
    expect(error.status).toBe(401);
    // Asking "who am I" while signed out is expected, not a lost session.
    expect(signedOut()).toBe(0);
  });

  it("signs in, receives both cookies, and reads the caller's roles", async () => {
    const { api, cookies } = browser(mock.url);
    await api.auth.login(MOCK_OWNER);
    expect(cookies.has("rexo_session")).toBe(true);
    expect(cookies.has("rexo_csrf")).toBe(true);
    const me = await api.auth.me();
    expect(me.admin.email).toBe(MOCK_OWNER.email);
    expect(me.roles).toEqual([{ role: "owner", organizationId: null, domainIds: [] }]);
  });

  it("shows a wrong password as a readable error without a field list", async () => {
    const { api } = browser(mock.url);
    const error = await failure(api.auth.login({ email: MOCK_OWNER.email, password: "wrong wrong wrong" }));
    expect(error.status).toBe(401);
    expect(error.code).toBe("invalid_credentials");
    expect(error.mfaRequired).toBe(false);
    expect(error.message).toMatch(/not correct/);
  });

  it("is refused when the CSRF header is missing, and accepted when the client adds it", async () => {
    const { api, cookies } = browser(mock.url);
    await api.auth.login(MOCK_OWNER);
    const orgs = await api.organizations.list();

    // The same request by hand, with the session cookie but no header.
    const raw = await fetch(`${mock.url}/api/v1/organizations`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `rexo_session=${cookies.get("rexo_session")}` },
      body: JSON.stringify({ name: "No header Ltd" }),
    });
    expect(raw.status).toBe(403);
    expect((await raw.json()).error.code).toBe("csrf_failed");

    const created = await api.organizations.create({ name: "With header Ltd" });
    expect(created.name).toBe("With header Ltd");
    expect((await api.organizations.list()).total).toBe(orgs.total + 1);
  });

  it("pages and searches mailboxes through the API", async () => {
    const { api } = browser(mock.url);
    await api.auth.login(MOCK_OWNER);
    const first = await api.mailboxes.list({ page: 1, pageSize: 10 });
    const second = await api.mailboxes.list({ page: 2, pageSize: 10 });
    expect(first.items).toHaveLength(10);
    expect(first.page).toBe(1);
    expect(second.page).toBe(2);
    expect(first.total).toBeGreaterThan(20);
    expect(first.total).toBe(second.total);
    expect(first.items.map((m) => m.id)).not.toContain(second.items[0].id);

    const found = await api.mailboxes.list({ q: "hana" });
    expect(found.total).toBe(1);
    expect(found.items[0].address).toBe("hana@example.org");
  });

  it("maps field errors from a rejected form", async () => {
    const { api } = browser(mock.url);
    await api.auth.login(MOCK_OWNER);
    const org = (await api.organizations.list()).items[0];
    const error = await failure(api.domains.create({ organizationId: org.id, name: "example.org" }));
    expect(error.status).toBe(422);
    expect(error.fields.name).toMatch(/already been added/);
  });

  it("walks a new domain through verification and DNS checks", async () => {
    const { api } = browser(mock.url);
    await api.auth.login(MOCK_OWNER);
    const org = (await api.organizations.list()).items[0];
    const domain = await api.domains.create({ organizationId: org.id, name: "new.example", defaultQuotaMb: 512 });
    expect(domain.status).toBe("pending");
    expect(domain.verificationToken).not.toBe("");

    await api.domains.verify(domain.id);
    expect((await api.domains.get(domain.id)).status).toBe("pending");
    await api.domains.verify(domain.id);
    expect((await api.domains.get(domain.id)).status).toBe("verified");

    const report = await api.domains.dns(domain.id);
    expect(report.records.map((r) => r.type)).toEqual(["MX", "SPF", "DKIM", "DMARC", "PTR"]);
    expect(report.records.some((r) => r.status !== "ok")).toBe(true);
    expect(report.checkedAt).not.toBeNull();
  });

  it("asks for a two-step code once it is switched on, and accepts a valid one", async () => {
    const { api } = browser(mock.url);
    const account = { email: "orgadmin@example.org", password: MOCK_OWNER.password };
    await api.auth.login(account);
    const enrollment = await api.auth.mfaEnroll();
    expect(enrollment.otpauthUrl.startsWith("otpauth://totp/")).toBe(true);
    const wrong = await failure(api.auth.mfaConfirm("000000"));
    expect(wrong.fields.code).toBeDefined();
    await api.auth.mfaConfirm(totp(enrollment.secret));
    expect((await api.auth.me()).admin.mfaEnabled).toBe(true);
    await api.auth.logout();

    const again = browser(mock.url);
    const prompt = await failure(again.api.auth.login(account));
    expect(prompt.status).toBe(401);
    expect(prompt.mfaRequired).toBe(true);
    expect(again.signedOut()).toBe(0);
    await again.api.auth.login({ ...account, totp: totp(enrollment.secret) });
    expect((await again.api.auth.me()).admin.email).toBe(account.email);
    await again.api.auth.mfaRemove();
    expect((await again.api.auth.me()).admin.mfaEnabled).toBe(false);
  });

  it("scopes a domain administrator and reports denied pages as 403", async () => {
    const { api, signedOut } = browser(mock.url);
    await api.auth.login({ email: "domainadmin@example.org", password: MOCK_OWNER.password });
    const domains = await api.domains.list();
    expect(domains.items.map((d) => d.name)).toEqual(["example.org"]);
    const denied = await failure(api.queue.list());
    expect(denied.isForbidden).toBe(true);
    expect(signedOut()).toBe(0);
  });

  it("normalises the queue and removes a message", async () => {
    const { api } = browser(mock.url);
    await api.auth.login(MOCK_OWNER);
    const queue = await api.queue.list({ page: 1, pageSize: 2 });
    expect(queue.total).toBe(3);
    expect(queue.items).toHaveLength(2);
    expect(queue.items[0].id).toMatch(/^[A-F0-9]{6,20}$/);
    expect(queue.items[0].recipients[0].reason).not.toBe("");
    await api.queue.remove(queue.items[0].id);
    expect((await api.queue.list()).total).toBe(2);
  });

  it("returns an API token's value exactly once", async () => {
    const { api } = browser(mock.url);
    await api.auth.login(MOCK_OWNER);
    const created = await api.tokens.create({ name: "Billing system" });
    expect(created.value).toMatch(/^rexo_/);
    const listed = await api.tokens.list();
    expect(listed.items[0].name).toBe("Billing system");
    expect(JSON.stringify(listed)).not.toContain(created.value);
  });

  it("notices when the session ends", async () => {
    const { api, cookies, signedOut } = browser(mock.url);
    await api.auth.login(MOCK_OWNER);
    cookies.delete("rexo_session");
    await failure(api.domains.list());
    expect(signedOut()).toBe(1);
  });
});

describe("first-run setup against the mock API", () => {
  let mock: { url: string; close: () => Promise<unknown> };
  beforeAll(async () => {
    mock = await startMock({ fresh: true });
  });
  afterAll(async () => {
    await mock.close();
  });

  it("refuses a wrong token, then creates the owner once", async () => {
    const { api } = browser(mock.url);
    expect(await api.setup.status()).toEqual({ needsSetup: true });
    const input = { name: "Sam Owner", email: "sam@example.org", password: "a long enough password", organizationName: "Example Trading Ltd" };

    const wrong = await failure(api.setup.bootstrap({ ...input, token: "nope" }));
    expect(wrong.status).toBe(403);
    expect(wrong.fields.token).toBeDefined();

    await api.setup.bootstrap({ ...input, token: MOCK_SETUP_TOKEN });
    expect(await api.setup.status()).toEqual({ needsSetup: false });

    const reused = await failure(api.setup.bootstrap({ ...input, token: MOCK_SETUP_TOKEN }));
    expect(reused.status).toBe(409);

    await api.auth.login({ email: input.email, password: input.password });
    expect((await api.organizations.list()).items.map((o) => o.name)).toEqual(["Example Trading Ltd"]);
  });
});

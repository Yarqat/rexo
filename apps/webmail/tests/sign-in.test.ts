import { createHash } from "node:crypto";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

/*
 * Sign-in with app-password-only organisations and passkeys. IMAP and the
 * API are stand-ins here; Redis (sessions, pending sign-ins, throttling) is a
 * real throwaway server. The route handlers themselves are driven with real
 * Request objects and a stand-in for Next.js's cookie jar.
 */

const imap = vi.hoisted(() => ({
  accepted: new Map<string, string>(),
  down: false,
  closed: [] as string[],
}));
vi.mock("@/lib/server/imap", () => ({
  verifyCredentials: vi.fn(async (address: string, password: string) => {
    if (imap.down) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    return imap.accepted.get(address) === password;
  }),
  closeImapSession: vi.fn(async (id: string) => {
    imap.closed.push(id);
  }),
  isAuthFailure: () => false,
  withImap: vi.fn(),
}));

type Call = { address: string; path: string; method: string; body: unknown };
const apiState = vi.hoisted(() => ({
  calls: [] as Call[],
  handler: null as null | ((call: Call) => unknown),
}));
vi.mock("@/lib/server/internal-api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/server/internal-api")>();
  return {
    ...actual,
    internalApi: vi.fn(async (address: string, path: string, init: { method?: string; body?: unknown } = {}) => {
      const call = { address, path, method: init.method ?? (init.body === undefined ? "GET" : "POST"), body: init.body };
      apiState.calls.push(call);
      if (!apiState.handler) throw new actual.InternalApiError(503, "internal_api_unavailable", "Unavailable.", 0);
      return apiState.handler(call);
    }),
  };
});

const jar = vi.hoisted(() => new Map<string, { value: string; options: Record<string, unknown> }>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const entry = jar.get(name);
      return entry && entry.value ? { name, value: entry.value } : undefined;
    },
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      jar.set(name, { value, options });
    },
  }),
}));

const { InternalApiError } = await import("@/lib/server/internal-api");
const { closeRedis } = await import("@/lib/server/redis");
const { loadSession, SESSION_COOKIE } = await import("@/lib/server/session");
const signIn = await import("@/lib/server/sign-in");
const loginRoute = await import("@/app/mailapi/auth/login/route");
const passkeyRoute = await import("@/app/mailapi/auth/passkey/route");
const logoutRoute = await import("@/app/mailapi/auth/logout/route");

const ADDRESS = "hana@example.org";
const PASSWORD = "mailbox-password-123";
const MINTED = { id: "0b6c1f4e-3a44-4b8e-9b55-2f9a3c1d7e10", secret: "minted-credential-secret-value", expiresAt: "2027-01-10T00:00:00.000Z" };
const OPTIONS = { challenge: "Y2hhbGxlbmdl", rpId: "mail.example.org", allowCredentials: [], userVerification: "required" };
const PASSKEY_ANSWER = { id: "Y3JlZA", rawId: "Y3JlZA", type: "public-key", response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" }, clientExtensionResults: {} };

let server: TestRedis;
let raw: Redis;

beforeAll(async () => {
  server = await startRedis();
  process.env.REDIS_URL = server.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  process.env.WEBMAIL_COOKIE_SECURE = "true";
  raw = new Redis(server.url);
});

afterAll(async () => {
  await closeRedis();
  await raw.quit();
  await server.stop();
  delete process.env.REXO_INTERNAL_TOKEN;
});

beforeEach(async () => {
  await raw.flushall();
  jar.clear();
  imap.accepted.clear();
  imap.down = false;
  imap.closed = [];
  apiState.calls = [];
  apiState.handler = null;
  process.env.REXO_INTERNAL_TOKEN = "t".repeat(64);
});

/** The API as seen from webmail, for one mailbox. */
function fakeApi(opts: { valid?: boolean; requireAppPasswords?: boolean; passkeys?: boolean; passkeyOk?: boolean; down?: string[]; recoveryKey?: string } = {}) {
  apiState.handler = (call) => {
    if (opts.down?.includes(call.path)) throw new InternalApiError(503, "internal_api_unavailable", "Unavailable.", 0);
    switch (call.path) {
      case "/identity/password-check": {
        const ok = (call.body as { password: string }).password === PASSWORD && (opts.valid ?? true);
        return { valid: ok, requireAppPasswords: opts.requireAppPasswords ?? false };
      }
      case "/identity/passkeys/authentication-options":
        return opts.passkeys ? { required: true, options: OPTIONS } : { required: false };
      case "/identity/passkeys/verify":
        if (opts.passkeyOk) return { ok: true };
        throw new InternalApiError(503, "internal_api_unavailable", "Unavailable.", 401, undefined, undefined, "invalid_passkey");
      case "/identity/webmail-credentials":
        if ((call.body as { password: string }).password !== PASSWORD) throw new Error("minted with the wrong password");
        imap.accepted.set(ADDRESS, MINTED.secret);
        return MINTED;
      case "/encryption/sign-in":
        if ((call.body as { password: string }).password !== PASSWORD) throw new Error("encryption asked with the wrong password");
        return opts.recoveryKey ? { state: "on", recoveryKey: opts.recoveryKey } : { state: "off" };
      default:
        if (call.path.startsWith("/identity/webmail-credentials/") && call.method === "DELETE") return { ok: true };
        throw new Error(`unexpected internal call ${call.method} ${call.path}`);
    }
  };
}

function post(path: string, body: unknown, ip = "203.0.113.25"): Request {
  return new Request(`https://mail.example.org${path}`, {
    method: "POST",
    headers: {
      origin: "https://mail.example.org",
      "x-forwarded-host": "mail.example.org",
      "x-forwarded-for": ip,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

const login = (password = PASSWORD, address = ADDRESS) => loginRoute.POST(post("/mailapi/auth/login", { address, password }));
const sessionId = () => jar.get(SESSION_COOKIE)?.value;
const pendingId = () => jar.get(signIn.PENDING_COOKIE)?.value;
const pendingKeyOf = (id: string) => `rexo:webmail:pending:${createHash("sha256").update(id).digest("hex")}`;

describe("pending sign-ins", () => {
  it("are sealed: nothing readable in Redis, and the key is a hash of the id", async () => {
    const id = await signIn.createPending(ADDRESS, "hunter2-very-secret", "imap");
    const keys = await raw.keys("*");
    expect(keys).toEqual([pendingKeyOf(id)]);
    const stored = (await raw.getBuffer(keys[0]!))!;
    const haystack = `${keys[0]} ${stored.toString("latin1")} ${stored.toString("base64")}`;
    for (const secret of ["hunter2-very-secret", ADDRESS, id]) expect(haystack).not.toContain(secret);
  });

  it("can be taken exactly once", async () => {
    const id = await signIn.createPending(ADDRESS, PASSWORD, "minted");
    expect(await signIn.takePending(id)).toMatchObject({ address: ADDRESS, password: PASSWORD, mode: "minted" });
    expect(await signIn.takePending(id)).toBeNull();
    expect(await raw.dbsize()).toBe(0);
  });

  it("expire after five minutes", async () => {
    const id = await signIn.createPending(ADDRESS, PASSWORD, "imap");
    const ttl = await raw.ttl(pendingKeyOf(id));
    expect(ttl).toBeGreaterThan(signIn.PENDING_TTL_SECONDS - 5);
    expect(ttl).toBeLessThanOrEqual(signIn.PENDING_TTL_SECONDS);
  });

  it("refuse tampered data, another pending's data and malformed ids", async () => {
    const a = await signIn.createPending(ADDRESS, "pw-a", "imap");
    const b = await signIn.createPending("lukas@example.org", "pw-b", "imap");
    await raw.set(pendingKeyOf(a), (await raw.getBuffer(pendingKeyOf(b)))!);
    expect(await signIn.takePending(a)).toBeNull();
    const c = await signIn.createPending(ADDRESS, "pw-c", "imap");
    const stored = (await raw.getBuffer(pendingKeyOf(c)))!;
    stored[stored.length - 1] = stored[stored.length - 1]! ^ 0xff;
    await raw.set(pendingKeyOf(c), stored);
    expect(await signIn.takePending(c)).toBeNull();
    for (const id of [undefined, "", "short", "../x", "A".repeat(43)]) expect(await signIn.takePending(id)).toBeNull();
  });
});

describe("signing in", () => {
  it("works with the mailbox password as before when nothing else is needed", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi();
    const res = await login();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ address: ADDRESS });
    const session = await loadSession(sessionId());
    expect(session).toMatchObject({ address: ADDRESS, password: PASSWORD });
    expect(session?.credentialId).toBeUndefined();
    // The API confirms it is the mailbox's own password, not an app password,
    // and (encrypted storage) gets the chance to make the mailbox's keys.
    expect(apiState.calls.map((c) => c.path)).toEqual(["/identity/password-check", "/identity/passkeys/authentication-options", "/encryption/sign-in"]);
    expect(session?.recoveryKey).toBeUndefined();
  });

  it("keeps a recovery key the API made at sign-in in the sealed session, to show once", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi({ recoveryKey: "ABCD-EFGH-JKMN-PQRS-TVWX-YZ23" });
    const res = await login();
    expect(res.status).toBe(200);
    expect((await loadSession(sessionId()))?.recoveryKey).toBe("ABCD-EFGH-JKMN-PQRS-TVWX-YZ23");
    // Never in the clear in Redis.
    const keys = await raw.keys("*");
    for (const k of keys) expect(String(await raw.getBuffer(k).catch(() => ""))).not.toContain("ABCD-EFGH");
  });

  it("signs in even when the encrypted storage step fails", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi({ down: ["/encryption/sign-in"] });
    const res = await login();
    expect(res.status).toBe(200);
    expect((await loadSession(sessionId()))?.recoveryKey).toBeUndefined();
  });

  it("refuses an app password, which Dovecot accepts for mail apps only", async () => {
    imap.accepted.set(ADDRESS, "abcd-efgh-ijkl-mnop");
    fakeApi();
    const res = await login("abcd-efgh-ijkl-mnop");
    expect(res.status).toBe(401);
    expect(sessionId()).toBeUndefined();
    expect(pendingId()).toBeUndefined();
  });

  it("stops when Dovecot takes a password the API cannot check", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi({ down: ["/identity/password-check"] });
    const res = await login();
    expect(res.status).toBe(503);
    expect(sessionId()).toBeUndefined();
  });

  it("works without the internal API at all, as before", async () => {
    delete process.env.REXO_INTERNAL_TOKEN;
    imap.accepted.set(ADDRESS, PASSWORD);
    const res = await login();
    expect(res.status).toBe(200);
    expect(apiState.calls).toEqual([]);
  });

  it("answers the same for a wrong password and for an unknown mailbox", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi();
    const wrong = await login("not-the-password");
    apiState.handler = () => {
      throw new InternalApiError(403, "mailbox_unavailable", "This mailbox cannot sign in.", 403, undefined, undefined, "mailbox_unavailable");
    };
    const unknown = await login(PASSWORD, "nobody@example.org");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.json()).toEqual(await unknown.json());
    expect(sessionId()).toBeUndefined();
  });

  it("treats a password the API cannot vouch for as wrong when the API is away", async () => {
    fakeApi({ down: ["/identity/password-check"] });
    const res = await login();
    expect(res.status).toBe(401);
  });

  it("swaps the mailbox password for an issued credential when app passwords are required", async () => {
    // Dovecot refuses the mailbox password (the organisation requires app passwords).
    fakeApi({ requireAppPasswords: true });
    const res = await login();
    expect(res.status).toBe(200);
    const session = await loadSession(sessionId());
    expect(session).toMatchObject({ address: ADDRESS, password: MINTED.secret, credentialId: MINTED.id });
    expect(JSON.stringify(session)).not.toContain(PASSWORD);
    expect(apiState.calls.map((c) => c.path)).toEqual([
      "/identity/password-check",
      "/identity/passkeys/authentication-options",
      // Before minting, so the new credential can open encrypted mail.
      "/encryption/sign-in",
      "/identity/webmail-credentials",
    ]);
  });

  it("withdraws an issued credential the mail server does not take, and signs nobody in", async () => {
    fakeApi({ requireAppPasswords: true });
    const handler = apiState.handler!;
    apiState.handler = (call) => {
      if (call.path === "/identity/webmail-credentials") return MINTED; // Not added to the fake Dovecot.
      return handler(call);
    };
    const res = await login();
    expect(res.status).toBe(503);
    expect(sessionId()).toBeUndefined();
    expect(apiState.calls.at(-1)).toMatchObject({ path: `/identity/webmail-credentials/${MINTED.id}`, method: "DELETE" });
  });

  it("does not issue anything for a right password when app passwords are not required", async () => {
    fakeApi({ requireAppPasswords: false });
    const res = await login();
    expect(res.status).toBe(401);
    expect(apiState.calls.map((c) => c.path)).toEqual(["/identity/password-check"]);
  });

  it("stops when the passkey check cannot be reached, rather than skipping the passkey", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi({ down: ["/identity/passkeys/authentication-options"] });
    const res = await login();
    expect(res.status).toBe(503);
    expect(sessionId()).toBeUndefined();
  });

  it("reports a mail server outage as such, without counting it as a failed attempt", async () => {
    imap.down = true;
    fakeApi();
    for (let i = 0; i < 12; i += 1) expect((await login()).status).toBe(503);
  });
});

describe("signing in with a passkey as the second step", () => {
  it("holds the password back and only sends the challenge", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi({ passkeys: true, passkeyOk: true });
    const res = await login();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ passkeyRequired: true, options: OPTIONS });
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
    expect(sessionId()).toBeUndefined();
    const cookie = jar.get(signIn.PENDING_COOKIE)!;
    expect(cookie.options).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/mailapi/auth", maxAge: 300 });
  });

  it("signs in after the API accepts the passkey, once", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi({ passkeys: true, passkeyOk: true });
    await login();
    const pending = pendingId()!;
    const res = await passkeyRoute.POST(post("/mailapi/auth/passkey", { response: PASSKEY_ANSWER }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ address: ADDRESS });
    expect(await loadSession(sessionId())).toMatchObject({ address: ADDRESS, password: PASSWORD });
    expect(apiState.calls.find((c) => c.path === "/identity/passkeys/verify")?.body).toEqual({ response: PASSKEY_ANSWER });

    // The same pending sign-in cannot be finished twice.
    jar.set(signIn.PENDING_COOKIE, { value: pending, options: {} });
    const again = await passkeyRoute.POST(post("/mailapi/auth/passkey", { response: PASSKEY_ANSWER }));
    expect(again.status).toBe(401);
    expect((await again.json()).error.code).toBe("sign_in_expired");
  });

  it("refuses a passkey the API does not accept, and the password must be entered again", async () => {
    imap.accepted.set(ADDRESS, PASSWORD);
    fakeApi({ passkeys: true, passkeyOk: false });
    await login();
    const res = await passkeyRoute.POST(post("/mailapi/auth/passkey", { response: PASSKEY_ANSWER }));
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("invalid_passkey");
    expect(sessionId()).toBeUndefined();
    expect(jar.get(signIn.PENDING_COOKIE)?.value).toBe("");
    expect(await raw.keys("rexo:webmail:pending:*")).toEqual([]);
  });

  it("issues the credential only after the passkey, when app passwords are required", async () => {
    fakeApi({ requireAppPasswords: true, passkeys: true, passkeyOk: true });
    await login();
    expect(apiState.calls.map((c) => c.path)).not.toContain("/identity/webmail-credentials");
    const res = await passkeyRoute.POST(post("/mailapi/auth/passkey", { response: PASSKEY_ANSWER }));
    expect(res.status).toBe(200);
    expect(await loadSession(sessionId())).toMatchObject({ password: MINTED.secret, credentialId: MINTED.id });
  });

  it("refuses a malformed answer and a missing pending sign-in", async () => {
    const malformed = await passkeyRoute.POST(post("/mailapi/auth/passkey", { response: { id: "x" } }));
    expect(malformed.status).toBe(400);
    const none = await passkeyRoute.POST(post("/mailapi/auth/passkey", { response: PASSKEY_ANSWER }));
    expect(none.status).toBe(401);
  });

  it("refuses a request from another site", async () => {
    const req = new Request("https://mail.example.org/mailapi/auth/passkey", {
      method: "POST",
      headers: { origin: "https://evil.example.com", "x-forwarded-host": "mail.example.org", "content-type": "application/json" },
      body: JSON.stringify({ response: PASSKEY_ANSWER }),
    });
    expect((await passkeyRoute.POST(req)).status).toBe(403);
  });
});

describe("signing out", () => {
  it("withdraws the credential issued for the session", async () => {
    fakeApi({ requireAppPasswords: true });
    await login();
    const session = (await loadSession(sessionId()))!;
    const req = new Request("https://mail.example.org/mailapi/auth/logout", {
      method: "POST",
      headers: { origin: "https://mail.example.org", "x-forwarded-host": "mail.example.org", "x-rexo-csrf": session.csrf },
    });
    const res = await logoutRoute.POST(req);
    expect(res.status).toBe(200);
    expect(apiState.calls.at(-1)).toMatchObject({ path: `/identity/webmail-credentials/${MINTED.id}`, method: "DELETE" });
    expect(await loadSession(session.id)).toBeNull();
  });

  it("signing in again on the same browser withdraws the old session's credential", async () => {
    fakeApi({ requireAppPasswords: true });
    await login();
    const first = sessionId();
    apiState.calls = [];
    await login();
    expect(sessionId()).not.toBe(first);
    expect(await loadSession(first)).toBeNull();
    expect(apiState.calls.some((c) => c.method === "DELETE" && c.path === `/identity/webmail-credentials/${MINTED.id}`)).toBe(true);
  });
});

const appPasswords = await import("@/app/mailapi/identity/app-passwords/route");
const passkeys = await import("@/app/mailapi/identity/passkeys/route");
const { createSession } = await import("@/lib/server/session");

describe("settings routes for app passwords and passkeys", () => {
  async function signedIn(): Promise<string> {
    const session = await createSession(ADDRESS, PASSWORD);
    jar.set(SESSION_COOKIE, { value: session.id, options: {} });
    return session.csrf;
  }

  function send(method: string, path: string, csrf: string, body?: unknown): Request {
    return new Request(`https://mail.example.org${path}`, {
      method,
      headers: {
        origin: "https://mail.example.org",
        "x-forwarded-host": "mail.example.org",
        "x-rexo-csrf": csrf,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  it("passes a valid new app password on as the signed-in mailbox", async () => {
    const csrf = await signedIn();
    apiState.handler = (call) => ({ id: MINTED.id, name: (call.body as { name: string }).name, createdAt: "2026-12-11T00:00:00.000Z", stoppedReason: null, password: "abcd-efgh-jkmn-pqrs" });
    const res = await appPasswords.POST(send("POST", "/mailapi/identity/app-passwords", csrf, { name: "  Phone " }));
    expect(res.status).toBe(201);
    // The session's credential goes along so the app password can open encrypted mail too.
    expect(apiState.calls).toEqual([{ address: ADDRESS, path: "/identity/app-passwords", method: "POST", body: { name: "Phone", credential: PASSWORD } }]);
  });

  it("refuses bad names and ids before calling the API", async () => {
    const csrf = await signedIn();
    fakeApi();
    expect((await appPasswords.POST(send("POST", "/mailapi/identity/app-passwords", csrf, { name: "" }))).status).toBe(400);
    expect((await appPasswords.POST(send("POST", "/mailapi/identity/app-passwords", csrf, { name: "x".repeat(61) }))).status).toBe(400);
    expect((await appPasswords.DELETE(send("DELETE", "/mailapi/identity/app-passwords?id=../../me", csrf))).status).toBe(400);
    expect((await passkeys.POST(send("POST", "/mailapi/identity/passkeys", csrf, { name: "Phone", response: "nope" }))).status).toBe(400);
    expect(apiState.calls).toEqual([]);
  });

  it("needs the CSRF token to change anything", async () => {
    await signedIn();
    fakeApi();
    const res = await appPasswords.POST(send("POST", "/mailapi/identity/app-passwords", "wrong", { name: "Phone" }));
    expect(res.status).toBe(403);
    expect(apiState.calls).toEqual([]);
  });

  it("removes a passkey only with the right password", async () => {
    const csrf = await signedIn();
    fakeApi();
    const handler = apiState.handler!;
    apiState.handler = (call) => (call.method === "DELETE" ? { ok: true } : handler(call));
    const wrong = await passkeys.DELETE(send("DELETE", "/mailapi/identity/passkeys", csrf, { id: MINTED.id, password: "not-it" }));
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error.fields.password).toBeDefined();
    expect(apiState.calls.some((c) => c.method === "DELETE")).toBe(false);

    const right = await passkeys.DELETE(send("DELETE", "/mailapi/identity/passkeys", csrf, { id: MINTED.id, password: PASSWORD }));
    expect(right.status).toBe(200);
    expect(apiState.calls.at(-1)).toMatchObject({ path: `/identity/passkeys/${MINTED.id}`, method: "DELETE" });
  });
});

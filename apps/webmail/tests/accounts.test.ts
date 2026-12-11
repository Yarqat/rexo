import { createHash } from "node:crypto";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

/*
 * Several mailboxes signed in on one browser. Redis is a real throwaway
 * server; IMAP, the internal API and Next.js's cookie jar are stand-ins, and
 * the route handlers are driven with real Request objects.
 */

const imap = vi.hoisted(() => ({
  accepted: new Map<string, string>(),
  closed: [] as string[],
  unseen: new Map<string, number>(),
  statusCalls: [] as { id: string; address: string; password: string }[],
  running: 0,
  maxRunning: 0,
  statusDelayMs: 0,
}));
vi.mock("@/lib/server/imap", () => ({
  verifyCredentials: vi.fn(async (address: string, password: string) => imap.accepted.get(address) === password),
  closeImapSession: vi.fn(async (id: string) => {
    imap.closed.push(id);
  }),
  isAuthFailure: () => false,
  withImap: vi.fn(async (session: { id: string; address: string; password: string }, fn: (client: unknown) => Promise<unknown>) => {
    const client = {
      status: async () => {
        imap.statusCalls.push({ id: session.id, address: session.address, password: session.password });
        imap.running += 1;
        imap.maxRunning = Math.max(imap.maxRunning, imap.running);
        await new Promise((r) => setTimeout(r, imap.statusDelayMs));
        imap.running -= 1;
        return { path: "INBOX", unseen: imap.unseen.get(session.address) ?? 0 };
      },
    };
    return fn(client);
  }),
}));

// The From check and "opened" signal belong to other tests; here only the mailbox matters.
vi.mock("@/lib/server/outgoing", () => ({ buildOutgoing: vi.fn(async () => ({})) }));

type Call = { address: string; path: string; method: string; body: unknown };
const apiState = vi.hoisted(() => ({
  calls: [] as Call[],
  passwords: new Map<string, string>(),
  passkeys: new Set<string>(),
  minted: new Set<string>(),
  counter: 0,
}));
vi.mock("@/lib/server/internal-api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/server/internal-api")>();
  return {
    ...actual,
    internalApi: vi.fn(async (address: string, path: string, init: { method?: string; body?: unknown } = {}) => {
      const call = { address, path, method: init.method ?? (init.body === undefined ? "GET" : "POST"), body: init.body };
      apiState.calls.push(call);
      const password = (init.body as { password?: string } | undefined)?.password;
      switch (path) {
        case "/identity/password-check":
          return { valid: apiState.passwords.get(address) === password, requireAppPasswords: apiState.minted.has(address) };
        case "/identity/passkeys/authentication-options":
          return apiState.passkeys.has(address) ? { required: true, options: { challenge: "Y2hhbGxlbmdl" } } : { required: false };
        case "/identity/passkeys/verify":
          return { ok: true };
        case "/identity/webmail-credentials": {
          apiState.counter += 1;
          const id = `0b6c1f4e-3a44-4b8e-9b55-${String(apiState.counter).padStart(12, "0")}`;
          const secret = `minted-${address}-${apiState.counter}`;
          imap.accepted.set(address, secret);
          return { id, secret, expiresAt: "2027-01-10T00:00:00.000Z" };
        }
        default:
          if (path.startsWith("/identity/webmail-credentials/") && call.method === "DELETE") return { ok: true };
          throw new Error(`unexpected internal call ${call.method} ${path}`);
      }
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

const { closeRedis } = await import("@/lib/server/redis");
const { createSession, loadSession, SESSION_COOKIE } = await import("@/lib/server/session");
const accounts = await import("@/lib/server/accounts");
const { deriveKey, sign } = await import("@/lib/server/crypto");
const { MAX_ATTEMPTS_PER_IP_AND_ADDRESS } = await import("@/lib/server/throttle");
const { runDue } = await import("@/lib/server/outbox/worker");
const loginRoute = await import("@/app/mailapi/auth/login/route");
const passkeyRoute = await import("@/app/mailapi/auth/passkey/route");
const logoutRoute = await import("@/app/mailapi/auth/logout/route");
const sessionRoute = await import("@/app/mailapi/session/route");
const accountsRoute = await import("@/app/mailapi/accounts/route");
const addRoute = await import("@/app/mailapi/accounts/add/route");
const switchRoute = await import("@/app/mailapi/accounts/switch/route");
const signOutRoute = await import("@/app/mailapi/accounts/sign-out/route");
const outboxRoute = await import("@/app/mailapi/outbox/route");

const { ACCOUNTS_COOKIE, ACCOUNT_HEADER, MAX_ACCOUNTS, decodeAccountList, encodeAccountList } = accounts;

const HANA = "hana@example.org";
const LUKAS = "lukas@example.org";
const MIRA = "mira@example.org";
const PASSKEY_ANSWER = { id: "Y3JlZA", rawId: "Y3JlZA", type: "public-key", response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" }, clientExtensionResults: {} };

let server: TestRedis;
let raw: Redis;

beforeAll(async () => {
  server = await startRedis();
  process.env.REDIS_URL = server.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  process.env.REXO_INTERNAL_TOKEN = "t".repeat(64);
  raw = new Redis(server.url);
});

afterAll(async () => {
  await closeRedis();
  await raw.quit();
  await server.stop();
  delete process.env.REXO_INTERNAL_TOKEN;
  delete process.env.WEBMAIL_COOKIE_SECURE;
});

beforeEach(async () => {
  await raw.flushall();
  jar.clear();
  imap.accepted.clear();
  imap.closed = [];
  imap.unseen.clear();
  imap.statusCalls = [];
  imap.running = 0;
  imap.maxRunning = 0;
  imap.statusDelayMs = 0;
  apiState.calls = [];
  apiState.passwords.clear();
  apiState.passkeys.clear();
  apiState.minted.clear();
  process.env.WEBMAIL_COOKIE_SECURE = "true";
  for (const [address, password] of [
    [HANA, "hana-password"],
    [LUKAS, "lukas-password"],
    [MIRA, "mira-password"],
  ] as const) {
    imap.accepted.set(address, password);
    apiState.passwords.set(address, password);
  }
});

/* -------------------------------- Helpers -------------------------------- */

const ORIGIN = "https://mail.example.org";

function request(path: string, init: { method?: string; body?: unknown; csrf?: string; account?: string; ip?: string } = {}): Request {
  const headers: Record<string, string> = { origin: ORIGIN, "x-forwarded-host": "mail.example.org", "x-forwarded-for": init.ip ?? "203.0.113.25" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.csrf) headers["x-rexo-csrf"] = init.csrf;
  if (init.account) headers[ACCOUNT_HEADER] = init.account;
  return new Request(`${ORIGIN}${path}`, { method: init.method ?? "POST", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

const activeId = () => jar.get(SESSION_COOKIE)?.value;
const listed = () => decodeAccountList(jar.get(ACCOUNTS_COOKIE)?.value) ?? [];
const sessionKeyOf = (id: string) => `rexo:webmail:session:${createHash("sha256").update(id).digest("hex")}`;

async function login(address: string, password: string): Promise<Response> {
  return loginRoute.POST(request("/mailapi/auth/login", { body: { address, password } }));
}

/** The session the browser would use for a request, with an optional tab header. */
async function current(account?: string) {
  return accounts.resolveSession(new Request(`${ORIGIN}/mailapi/session`, { headers: account ? { [ACCOUNT_HEADER]: account } : {} }));
}

async function csrfOf(address: string): Promise<string> {
  const s = await current(address);
  return s!.csrf;
}

async function add(address: string, password: string, csrf?: string, ip?: string): Promise<Response> {
  return addRoute.POST(request("/mailapi/accounts/add", { body: { address, password }, csrf: csrf ?? (await current())?.csrf, ip }));
}

/** Puts `n` ready-made sessions on the browser, as if each had been signed in. */
async function browserWith(n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) ids.push((await createSession(`user${i}@example.org`, `pw-${i}`)).id);
  jar.set(SESSION_COOKIE, { value: ids[0]!, options: {} });
  jar.set(ACCOUNTS_COOKIE, { value: encodeAccountList(ids), options: {} });
  return ids;
}

/* --------------------------------- Tests --------------------------------- */

describe("the signed account list", () => {
  const ids = () => Array.from({ length: MAX_ACCOUNTS }, (_, i) => Buffer.alloc(32, i + 1).toString("base64url"));
  const forge = (list: string[]) => ["v1", ...list, sign(deriveKey("accounts-cookie/v1"), `rexo_wm_accounts/v1\n${list.join(".")}`)].join(".");

  it("round-trips and holds twenty ids comfortably inside a 4 KB cookie", () => {
    const value = encodeAccountList(ids());
    expect(decodeAccountList(value)).toEqual(ids());
    const header = `${ACCOUNTS_COOKIE}=${value}; Max-Age=43200; Path=/; HttpOnly; Secure; SameSite=Lax`;
    expect(header.length).toBeLessThan(1100);
  });

  it("holds ids only, never an address", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const value = jar.get(ACCOUNTS_COOKIE)!.value;
    expect(value).not.toMatch(/@|hana|lukas|password/i);
  });

  it("refuses to write or read more than twenty", () => {
    const tooMany = [...ids(), Buffer.alloc(32, 99).toString("base64url")];
    expect(() => encodeAccountList(tooMany)).toThrow();
    expect(decodeAccountList(forge(tooMany))).toBeNull();
    expect(decodeAccountList(forge(ids()))).toEqual(ids());
  });

  it("rejects any change: an id, the order, an extra id, the signature, another secret", () => {
    const list = ids().slice(0, 3);
    const value = encodeAccountList(list);
    const parts = value.split(".");
    const flipped = [...parts];
    flipped[1] = `${flipped[1]!.slice(0, -1)}${flipped[1]!.endsWith("A") ? "B" : "A"}`;
    expect(decodeAccountList(flipped.join("."))).toBeNull();
    expect(decodeAccountList([parts[0], parts[2], parts[1], parts[3], parts[4]].join("."))).toBeNull();
    expect(decodeAccountList([parts[0], ...parts.slice(1, -1), ids()[5], parts.at(-1)].join("."))).toBeNull();
    expect(decodeAccountList(`${value.slice(0, -1)}${value.endsWith("A") ? "B" : "A"}`)).toBeNull();
    expect(decodeAccountList(value.replace(/^v1/, "v2"))).toBeNull();
    for (const junk of [undefined, "", "v1", "v1.x", `v1.${list[0]}`, "x".repeat(5000)]) expect(decodeAccountList(junk)).toBeNull();
    process.env.REXO_SECRET_KEY = "f".repeat(64);
    expect(decodeAccountList(value)).toBeNull();
    process.env.REXO_SECRET_KEY = TEST_SECRET;
  });

  it("is ignored when tampered with: only the active session cookie counts", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const [hanaId, lukasId] = listed();
    jar.set(SESSION_COOKIE, { value: hanaId!, options: {} });
    const value = jar.get(ACCOUNTS_COOKIE)!.value;
    jar.set(ACCOUNTS_COOKIE, { value: `${value.slice(0, -2)}xx`, options: {} });
    await expect(current(LUKAS)).rejects.toMatchObject({ status: 401, code: "account_signed_out" });
    expect((await current())?.address).toBe(HANA);
    const res = await accountsRoute.GET(request("/mailapi/accounts", { method: "GET" }));
    expect((await res.json()).items.map((i: { address: string }) => i.address)).toEqual([HANA]);
    // The other mailbox's session is untouched in Redis; this browser simply cannot reach it any more.
    expect(await loadSession(lukasId)).not.toBeNull();
  });
});

describe("cookies", () => {
  it("are HttpOnly, Secure and SameSite=Lax for the whole site", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    for (const name of [SESSION_COOKIE, ACCOUNTS_COOKIE]) {
      expect(jar.get(name)!.options).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/" });
      expect(jar.get(name)!.options.maxAge).toBeGreaterThan(0);
    }
  });

  it("honour the setting that turns Secure off for local development", async () => {
    process.env.WEBMAIL_COOKIE_SECURE = "false";
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    for (const name of [SESSION_COOKIE, ACCOUNTS_COOKIE]) expect(jar.get(name)!.options).toMatchObject({ httpOnly: true, secure: false, sameSite: "lax" });
  });
});

describe("adding a mailbox", () => {
  it("needs that mailbox's own password, and keeps the first one signed in", async () => {
    await login(HANA, "hana-password");
    const hanaId = activeId()!;
    const wrong = await add(LUKAS, "hana-password");
    expect(wrong.status).toBe(401);
    expect(listed()).toEqual([hanaId]);

    const res = await add(LUKAS, "lukas-password");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ address: LUKAS });
    expect(listed()).toHaveLength(2);
    expect((await loadSession(activeId()))?.address).toBe(LUKAS);
    expect(await loadSession(hanaId)).toMatchObject({ address: HANA });
  });

  it("needs to be signed in already, with that session's CSRF token, from our own page", async () => {
    const res = await addRoute.POST(request("/mailapi/accounts/add", { body: { address: LUKAS, password: "lukas-password" } }));
    expect(res.status).toBe(401);
    await login(HANA, "hana-password");
    const noToken = await addRoute.POST(request("/mailapi/accounts/add", { body: { address: LUKAS, password: "lukas-password" } }));
    expect(noToken.status).toBe(403);
    const csrf = (await current())!.csrf;
    const otherSite = new Request(`${ORIGIN}/mailapi/accounts/add`, {
      method: "POST",
      headers: { origin: "https://evil.example.com", "x-forwarded-host": "mail.example.org", "content-type": "application/json", "x-rexo-csrf": csrf },
      body: JSON.stringify({ address: LUKAS, password: "lukas-password" }),
    });
    expect((await addRoute.POST(otherSite)).status).toBe(403);
    expect(listed()).toHaveLength(1);
  });

  it("asks for the passkey of a mailbox that has one, before anything is added", async () => {
    apiState.passkeys.add(LUKAS);
    await login(HANA, "hana-password");
    const hanaId = activeId()!;
    const csrf = (await current())!.csrf;
    const first = await add(LUKAS, "lukas-password", csrf);
    expect(await first.json()).toEqual({ passkeyRequired: true, options: { challenge: "Y2hhbGxlbmdl" } });
    expect(listed()).toEqual([hanaId]);
    expect(jar.get("rexo_mail_pending_add")!.options).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/mailapi" });

    const second = await addRoute.POST(request("/mailapi/accounts/add", { body: { response: PASSKEY_ANSWER }, csrf }));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ address: LUKAS });
    expect(listed()).toHaveLength(2);
    expect(await loadSession(hanaId)).not.toBeNull();
    // Used once: the same answer cannot add it again.
    const again = await addRoute.POST(request("/mailapi/accounts/add", { body: { response: PASSKEY_ANSWER }, csrf: (await current())!.csrf }));
    expect(again.status).toBe(401);
  });

  it("can finish the passkey step at the sign-in page's passkey route too, still as an addition", async () => {
    apiState.passkeys.add(LUKAS);
    await login(HANA, "hana-password");
    const hanaId = activeId()!;
    await add(LUKAS, "lukas-password");
    const res = await passkeyRoute.POST(request("/mailapi/auth/passkey", { body: { response: PASSKEY_ANSWER } }));
    expect(res.status).toBe(200);
    expect(listed()).toHaveLength(2);
    expect(await loadSession(hanaId)).not.toBeNull();
  });

  it("does not let a pending sign-in from the sign-in page finish as an addition", async () => {
    apiState.passkeys.add(LUKAS);
    await login(HANA, "hana-password");
    const csrf = (await current())!.csrf;
    await login(LUKAS, "lukas-password"); // Pending, path /mailapi/auth.
    const res = await addRoute.POST(request("/mailapi/accounts/add", { body: { response: PASSKEY_ANSWER }, csrf }));
    expect(res.status).toBe(401);
  });

  it("is throttled like signing in", async () => {
    await login(HANA, "hana-password");
    const csrf = (await current())!.csrf;
    for (let i = 0; i < MAX_ATTEMPTS_PER_IP_AND_ADDRESS; i += 1) expect((await add(LUKAS, "guess", csrf)).status).toBe(401);
    const blocked = await add(LUKAS, "lukas-password", csrf);
    expect(blocked.status).toBe(429);
    expect(listed()).toHaveLength(1);
  });

  it("issues its own webmail credential when the organisation requires app passwords", async () => {
    apiState.minted.add(LUKAS);
    imap.accepted.delete(LUKAS);
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const lukas = await current(LUKAS);
    expect(lukas?.credentialId).toMatch(/^0b6c1f4e/);
    expect(lukas?.password).not.toBe("lukas-password");
    expect((await current(HANA))?.credentialId).toBeUndefined();
  });

  it("replaces the session of a mailbox added a second time, instead of keeping two", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const firstLukas = activeId()!;
    await add(LUKAS, "lukas-password");
    expect(listed()).toHaveLength(2);
    expect(await loadSession(firstLukas)).toBeNull();
    expect(imap.closed).toContain(firstLukas);
  });

  it("allows twenty mailboxes and refuses a twenty-first before checking any password", async () => {
    await browserWith(MAX_ACCOUNTS - 1);
    const ok = await add(LUKAS, "lukas-password");
    expect(ok.status).toBe(200);
    expect(listed()).toHaveLength(MAX_ACCOUNTS);
    expect(jar.get(ACCOUNTS_COOKIE)!.value.length).toBeLessThan(1000);

    apiState.calls = [];
    const throttleBefore = await raw.keys("rexo:webmail:throttle:*").then((keys) => Promise.all(keys.sort().map((k) => raw.get(k))));
    const refused = await add(MIRA, "mira-password");
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe("too_many_accounts");
    expect(apiState.calls).toEqual([]);
    // Not even counted as an attempt.
    const throttleAfter = await raw.keys("rexo:webmail:throttle:*").then((keys) => Promise.all(keys.sort().map((k) => raw.get(k))));
    expect(throttleAfter).toEqual(throttleBefore);
    expect(listed()).toHaveLength(MAX_ACCOUNTS);

    // Signing in again to one that is already there is still fine at the limit.
    expect((await add(LUKAS, "lukas-password")).status).toBe(200);
    expect(listed()).toHaveLength(MAX_ACCOUNTS);
  });

  it("refuses at the limit even when it was reached during the passkey step, and withdraws what it issued", async () => {
    apiState.passkeys.add(MIRA);
    apiState.minted.add(MIRA);
    imap.accepted.delete(MIRA);
    const ids = await browserWith(MAX_ACCOUNTS - 1);
    const csrf = (await current())!.csrf;
    await add(MIRA, "mira-password", csrf);
    // Meanwhile another tab fills the last place.
    const extra = await createSession(LUKAS, "lukas-password");
    jar.set(ACCOUNTS_COOKIE, { value: encodeAccountList([...ids, extra.id]), options: {} });
    const res = await addRoute.POST(request("/mailapi/accounts/add", { body: { response: PASSKEY_ANSWER }, csrf }));
    expect(res.status).toBe(409);
    expect(apiState.calls.map((c) => c.path)).not.toContain("/identity/webmail-credentials");
    expect(listed()).toHaveLength(MAX_ACCOUNTS);
  });
});

describe("choosing the mailbox for a request", () => {
  it("uses the active mailbox without the header, and the named one with it", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    expect((await current())?.address).toBe(LUKAS);
    expect((await current(HANA))?.address).toBe(HANA);
    expect((await current("HANA@Example.org"))?.address).toBe(HANA);
    // A tab on another mailbox does not change the active one.
    expect((await loadSession(activeId()))?.address).toBe(LUKAS);
  });

  it("takes the choice from ?account= on GET only, for images and downloads", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const get = (method: string, q: string) => accounts.resolveSession(new Request(`${ORIGIN}/mailapi/image?${q}`, { method }));
    expect((await get("GET", `account=${encodeURIComponent(HANA)}`))?.address).toBe(HANA);
    expect((await get("POST", `account=${encodeURIComponent(HANA)}`))?.address).toBe(LUKAS);
    await expect(get("GET", "account=mira%40example.org")).rejects.toMatchObject({ code: "account_signed_out" });
  });

  it("never selects a mailbox that is not signed in on this browser, even one with a live session elsewhere", async () => {
    await login(HANA, "hana-password");
    const elsewhere = await createSession(MIRA, "mira-password");
    await expect(current(MIRA)).rejects.toMatchObject({ status: 401, code: "account_signed_out" });
    await expect(current("x".repeat(400))).rejects.toMatchObject({ code: "account_signed_out" });
    const res = await sessionRoute.GET(request("/mailapi/session", { method: "GET", account: MIRA }));
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("account_signed_out");
    expect(await loadSession(elsewhere.id)).not.toBeNull();
  });

  it("checks the CSRF token of the mailbox the request is for", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const hanaToken = await csrfOf(HANA);
    const lukasToken = await csrfOf(LUKAS);
    expect(hanaToken).not.toBe(lukasToken);
    const crossed = await logoutRoute.POST(request("/mailapi/auth/logout", { csrf: hanaToken, account: LUKAS }));
    expect(crossed.status).toBe(403);
    expect((await crossed.json()).error.code).toBe("bad_csrf");
    const noHeader = await logoutRoute.POST(request("/mailapi/auth/logout", { csrf: hanaToken }));
    expect(noHeader.status).toBe(403); // Lukas is active.
    expect(listed()).toHaveLength(2);
  });

  it("drops expired sessions silently and moves on to a mailbox still signed in", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    await add(MIRA, "mira-password");
    const [hanaId, lukasId, miraId] = listed();
    await raw.del(sessionKeyOf(lukasId!));
    await expect(current(LUKAS)).rejects.toMatchObject({ code: "account_signed_out" });

    const res = await accountsRoute.GET(request("/mailapi/accounts", { method: "GET" }));
    expect((await res.json()).items.map((i: { address: string }) => i.address)).toEqual([HANA, MIRA]);
    expect(listed()).toEqual([hanaId, miraId]);

    // The active mailbox expires: the next request without the header uses another, which becomes active.
    await raw.del(sessionKeyOf(miraId!));
    expect((await current())?.address).toBe(HANA);
    expect(activeId()).toBe(hanaId);
    // With the header it does not fall back.
    await expect(current(MIRA)).rejects.toMatchObject({ code: "account_signed_out" });

    await raw.del(sessionKeyOf(hanaId!));
    expect(await current()).toBeNull();
  });

  it("only extends the expiry of the session a request uses", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const [hanaId, lukasId] = listed();
    await raw.expire(sessionKeyOf(hanaId!), 100);
    await raw.expire(sessionKeyOf(lukasId!), 100);
    await current(LUKAS);
    await accountsRoute.GET(request("/mailapi/accounts", { method: "GET", account: LUKAS }));
    expect(await raw.ttl(sessionKeyOf(hanaId!))).toBeLessThanOrEqual(100);
    expect(await raw.ttl(sessionKeyOf(lukasId!))).toBeGreaterThan(1000);
  });

  it("still works for a browser signed in before the list existed", async () => {
    const s = await createSession(HANA, "hana-password");
    jar.set(SESSION_COOKIE, { value: s.id, options: {} });
    expect((await current())?.id).toBe(s.id);
    await sessionRoute.GET(request("/mailapi/session", { method: "GET" }));
    expect(listed()).toEqual([s.id]);
  });
});

describe("switching", () => {
  it("makes another signed-in mailbox active and answers with its session info and token", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const [hanaId] = listed();
    const res = await switchRoute.POST(request("/mailapi/accounts/switch", { body: { address: HANA }, csrf: await csrfOf(LUKAS) }));
    expect(res.status).toBe(200);
    const info = await res.json();
    expect(info.address).toBe(HANA);
    expect(info.csrf).toBe(await csrfOf(HANA));
    expect(info.settings).toBeDefined();
    expect(activeId()).toBe(hanaId);
    expect(listed()).toHaveLength(2);
  });

  it("refuses a mailbox that is not signed in on this browser", async () => {
    await login(HANA, "hana-password");
    await createSession(MIRA, "mira-password");
    const res = await switchRoute.POST(request("/mailapi/accounts/switch", { body: { address: MIRA }, csrf: await csrfOf(HANA) }));
    expect(res.status).toBe(401);
    expect((await loadSession(activeId()))?.address).toBe(HANA);
  });

  it("keeps the session route from switching the browser when a tab reads another mailbox", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const lukasId = activeId();
    const res = await sessionRoute.GET(request("/mailapi/session", { method: "GET", account: HANA }));
    expect((await res.json()).address).toBe(HANA);
    expect(activeId()).toBe(lukasId);
  });
});

describe("signing out", () => {
  it("of one mailbox ends only that session and its credential; the others stay", async () => {
    apiState.minted.add(HANA);
    apiState.minted.add(LUKAS);
    imap.accepted.delete(HANA);
    imap.accepted.delete(LUKAS);
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    await add(MIRA, "mira-password");
    const hana = (await current(HANA))!;
    const lukas = (await current(LUKAS))!;
    apiState.calls = [];

    const res = await signOutRoute.POST(request("/mailapi/accounts/sign-out", { body: { address: HANA }, csrf: await csrfOf(MIRA) }));
    expect(await res.json()).toEqual({ ok: true, active: MIRA });
    expect(apiState.calls).toEqual([expect.objectContaining({ method: "DELETE", path: `/identity/webmail-credentials/${hana.credentialId}` })]);
    expect(imap.closed).toEqual([hana.id]);
    expect(await loadSession(hana.id)).toBeNull();
    expect(await loadSession(lukas.id)).not.toBeNull();
    expect(listed()).toHaveLength(2);
    await expect(current(HANA)).rejects.toMatchObject({ code: "account_signed_out" });
  });

  it("of the active mailbox switches to the next one", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const [hanaId] = listed();
    const res = await signOutRoute.POST(request("/mailapi/accounts/sign-out", { body: { address: LUKAS }, csrf: await csrfOf(LUKAS) }));
    expect(await res.json()).toEqual({ ok: true, active: HANA });
    expect(activeId()).toBe(hanaId);
  });

  it("from the old logout route signs out of the current mailbox only", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const res = await logoutRoute.POST(request("/mailapi/auth/logout", { csrf: await csrfOf(HANA), account: HANA }));
    expect(res.status).toBe(200);
    expect((await current())?.address).toBe(LUKAS);
    expect(listed()).toHaveLength(1);
  });

  it("of all ends every session and clears both cookies", async () => {
    apiState.minted.add(LUKAS);
    imap.accepted.delete(LUKAS);
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const ids = listed();
    const lukas = (await current(LUKAS))!;
    const res = await signOutRoute.POST(request("/mailapi/accounts/sign-out", { body: {}, csrf: await csrfOf(LUKAS) }));
    expect(await res.json()).toEqual({ ok: true, active: null });
    for (const id of ids) expect(await loadSession(id)).toBeNull();
    expect(apiState.calls.some((c) => c.method === "DELETE" && c.path.endsWith(lukas.credentialId!))).toBe(true);
    expect(jar.get(SESSION_COOKIE)?.value).toBe("");
    expect(jar.get(ACCOUNTS_COOKIE)?.value).toBe("");
    expect(jar.get(ACCOUNTS_COOKIE)?.options.maxAge).toBe(0);
  });

  it("signing in from the sign-in page replaces the active mailbox and keeps the others", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const [hanaId, lukasId] = listed();
    await login(MIRA, "mira-password");
    expect(await loadSession(lukasId)).toBeNull();
    expect(await loadSession(hanaId)).not.toBeNull();
    expect((await loadSession(activeId()))?.address).toBe(MIRA);
    expect(listed()).toHaveLength(2);
  });
});

describe("the account list route", () => {
  it("lists every mailbox with its colour, and answers at once with null for counts not known yet", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    imap.unseen.set(HANA, 4);
    imap.unseen.set(LUKAS, 0);
    imap.statusDelayMs = 50;
    const first = await (await accountsRoute.GET(request("/mailapi/accounts", { method: "GET" }))).json();
    expect(first.active).toBe(LUKAS);
    expect(first.items).toEqual([
      { address: HANA, displayName: "", color: accounts.accountColor(HANA), unread: null },
      { address: LUKAS, displayName: "", color: accounts.accountColor(LUKAS), unread: null },
    ]);
    await vi.waitFor(async () => expect(await accounts.cachedUnread([HANA, LUKAS])).toEqual([4, 0]));
    const second = await (await accountsRoute.GET(request("/mailapi/accounts", { method: "GET", account: HANA }))).json();
    expect(second.active).toBe(HANA);
    expect(second.items.map((i: { unread: number }) => i.unread)).toEqual([4, 0]);
    // Cached: no further IMAP checks.
    expect(imap.statusCalls).toHaveLength(2);
  });

  it("counts with each mailbox's own credentials, at most four at a time for twenty mailboxes", async () => {
    const ids = await browserWith(MAX_ACCOUNTS);
    imap.statusDelayMs = 20;
    const started = Date.now();
    const res = await accountsRoute.GET(request("/mailapi/accounts", { method: "GET" }));
    expect(Date.now() - started).toBeLessThan(1000);
    expect((await res.json()).items).toHaveLength(MAX_ACCOUNTS);
    await vi.waitFor(() => expect(imap.statusCalls).toHaveLength(MAX_ACCOUNTS), { timeout: 5000 });
    expect(imap.maxRunning).toBeLessThanOrEqual(4);
    for (const call of imap.statusCalls) {
      const i = ids.indexOf(call.id);
      expect(call).toEqual({ id: ids[i], address: `user${i}@example.org`, password: `pw-${i}` });
    }
  });
});

describe("workers", () => {
  it("send a held message with the mailbox of the tab that sent it, not the active one", async () => {
    await login(HANA, "hana-password");
    await add(LUKAS, "lukas-password");
    const res = await outboxRoute.POST(
      request("/mailapi/outbox", { body: { to: "x@example.com", subject: "From Hana's tab", html: "<p>hi</p>" }, csrf: await csrfOf(HANA), account: HANA }),
    );
    expect(res.status).toBe(201);
    const sent: { address: string; password: string }[] = [];
    await runDue(
      {
        send: async (job) => {
          sent.push({ address: job.address, password: job.password });
          return { raw: Buffer.alloc(0), envelope: { from: job.address, to: [] }, messageId: "<m@x>", uploads: [] } as never;
        },
        finish: async () => true,
      },
      Date.now() + 60_000,
    );
    expect(sent).toEqual([{ address: HANA, password: "hana-password" }]);
  });
});

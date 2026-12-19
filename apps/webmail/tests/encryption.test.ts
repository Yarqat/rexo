import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

/*
 * Encrypted storage in webmail: the routes that pass the person's password
 * to the API, the recovery key kept (sealed) in the session until it is
 * confirmed, the password change that keeps the session working, and the
 * small helpers the screens use. The API and IMAP are stand-ins; Redis is a
 * real throwaway server.
 */

const imap = vi.hoisted(() => ({ accepted: new Map<string, string>(), closed: [] as string[] }));
vi.mock("@/lib/server/imap", () => ({
  verifyCredentials: vi.fn(async (address: string, password: string) => imap.accepted.get(address) === password),
  closeImapSession: vi.fn(async (id: string) => {
    imap.closed.push(id);
  }),
  isAuthFailure: () => false,
  withImap: vi.fn(),
}));

type Call = { address: string; path: string; method: string; body: unknown; query?: unknown };
const apiState = vi.hoisted(() => ({ calls: [] as Call[], handler: null as null | ((call: Call) => unknown) }));
vi.mock("@/lib/server/internal-api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/server/internal-api")>();
  return {
    ...actual,
    internalApi: vi.fn(async (address: string, path: string, init: { method?: string; body?: unknown; query?: unknown } = {}) => {
      const call = { address, path, method: init.method ?? (init.body === undefined ? "GET" : "POST"), body: init.body, query: init.query };
      apiState.calls.push(call);
      if (!apiState.handler) throw new actual.InternalApiError(503, "internal_api_unavailable", "Unavailable.", 0);
      return apiState.handler(call);
    }),
  };
});

const jar = vi.hoisted(() => new Map<string, { value: string }>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.get(name)?.value ? { name, value: jar.get(name)!.value } : undefined),
    set: (name: string, value: string) => jar.set(name, { value }),
  }),
}));

const { InternalApiError } = await import("@/lib/server/internal-api");
const { closeRedis } = await import("@/lib/server/redis");
const { createSession, loadSession, SESSION_COOKIE } = await import("@/lib/server/session");
const shared = await import("@/lib/shared/encryption");
const statusRoute = await import("@/app/mailapi/encryption/route");
const recoveryRoute = await import("@/app/mailapi/encryption/recovery-key/route");
const confirmRoute = await import("@/app/mailapi/encryption/recovery-key/confirm/route");
const recoverRoute = await import("@/app/mailapi/encryption/recover/route");
const startOverRoute = await import("@/app/mailapi/encryption/start-over/route");
const existingRoute = await import("@/app/mailapi/encryption/existing-mail/route");
const passwordRoute = await import("@/app/mailapi/account/password/route");

const ADDRESS = "hana@example.org";
const PASSWORD = "mailbox-password-123";
const KEY = "ABCD-EFGH-JKMN-PQRS-TVWX-YZ23";
const STATUS = { state: "on", choice: "organization", enabled: true, keys: true, locked: false, recoveryKeySaved: false, existingMail: null, unencryptedMessages: null };

let server: TestRedis;
let raw: Redis;

beforeAll(async () => {
  server = await startRedis();
  process.env.REDIS_URL = server.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  process.env.WEBMAIL_COOKIE_SECURE = "true";
  process.env.REXO_INTERNAL_TOKEN = "t".repeat(64);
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
  imap.closed = [];
  apiState.calls = [];
  apiState.handler = null;
  process.env.REXO_INTERNAL_TOKEN = "t".repeat(64);
});

async function signedIn(extra: { credentialId?: string; recoveryKey?: string; password?: string } = {}) {
  const session = await createSession(ADDRESS, extra.password ?? PASSWORD, extra);
  jar.set(SESSION_COOKIE, { value: session.id });
  return session;
}

function request(method: string, path: string, csrf: string, body?: unknown): Request {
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

describe("the helpers the screens share", () => {
  it("recognises recovery keys as the API hands them out", () => {
    expect(shared.isRecoveryKey(KEY)).toBe(true);
    expect(shared.isRecoveryKey(KEY.toLowerCase())).toBe(false);
    expect(shared.isRecoveryKey("ABCD-EFGH")).toBe(false);
    expect(shared.isRecoveryKey("UUUU-UUUU-UUUU-UUUU-UUUU-UUUU")).toBe(false);
  });

  it("writes a plain recovery key file", () => {
    const text = shared.recoveryKeyFile(ADDRESS, KEY, new Date("2026-12-19T10:00:00Z"));
    expect(text).toContain(`Mailbox: ${ADDRESS}`);
    expect(text).toContain(`Recovery key: ${KEY}`);
    expect(text).toContain("Made: 2026-12-19");
    expect(shared.recoveryKeyFileName("Hana.Sato@Example.org")).toBe("rexo-recovery-key-hana.sato-example.org.txt");
  });

  it("describes every state plainly and never claims end-to-end encryption", () => {
    for (const state of ["on", "waiting", "locked", "off"] as const) {
      for (const keys of [true, false]) {
        const { title, line } = shared.encryptionSummary({ state, keys });
        expect(title.length).toBeGreaterThan(0);
        expect(line).not.toMatch(/end-to-end/i);
      }
    }
    expect(shared.encryptionSummary({ state: "locked", keys: true }).line).toMatch(/recovery key/);
    expect(shared.encryptionSummary({ state: "off", keys: true }).line).toMatch(/stays encrypted/);
  });

  it("checks a new password like the server does", () => {
    expect(shared.newPasswordProblem("short", "short", "x")?.field).toBe("newPassword");
    expect(shared.newPasswordProblem("aaaaaaaaaaaa", "aaaaaaaaaaaa", "x")?.message).toMatch(/easy to guess/);
    expect(shared.newPasswordProblem(PASSWORD, PASSWORD, PASSWORD)?.message).toMatch(/different/);
    expect(shared.newPasswordProblem("a-new-password-1", "a-new-password-2", PASSWORD)?.field).toBe("repeat");
    expect(shared.newPasswordProblem("a-new-password-1", "a-new-password-1", PASSWORD)).toBeNull();
  });
});

describe("encrypted storage routes", () => {
  it("answers 'off' without asking anyone when the server has no internal API", async () => {
    delete process.env.REXO_INTERNAL_TOKEN;
    const s = await signedIn();
    const res = await statusRoute.GET(request("GET", "/mailapi/encryption", s.csrf));
    expect(await res.json()).toEqual(shared.NO_ENCRYPTION);
    expect(apiState.calls).toEqual([]);
  });

  it("shows a recovery key kept in the session until the person has saved it", async () => {
    const s = await signedIn({ recoveryKey: KEY });
    apiState.handler = () => STATUS;
    const res = await statusRoute.GET(request("GET", "/mailapi/encryption?counts=1", s.csrf));
    expect(await res.json()).toMatchObject({ state: "on", recoveryKey: KEY });
    expect(apiState.calls[0]).toMatchObject({ path: "/encryption", query: { counts: 1 } });
    apiState.handler = () => ({ ...STATUS, recoveryKeySaved: true });
    const saved = await statusRoute.GET(request("GET", "/mailapi/encryption", s.csrf));
    expect(await saved.json()).not.toHaveProperty("recoveryKey");
  });

  it("makes a new recovery key with the password and keeps it sealed until confirmed", async () => {
    const s = await signedIn();
    const empty = await recoveryRoute.POST(request("POST", "/mailapi/encryption/recovery-key", s.csrf, { password: "" }));
    expect(empty.status).toBe(400);
    expect(apiState.calls).toEqual([]);

    apiState.handler = (call) => (call.path === "/encryption/recovery-key" ? { recoveryKey: KEY } : { ...STATUS, recoveryKeySaved: true });
    const res = await recoveryRoute.POST(request("POST", "/mailapi/encryption/recovery-key", s.csrf, { password: PASSWORD }));
    expect(await res.json()).toEqual({ recoveryKey: KEY });
    expect(apiState.calls[0]).toMatchObject({ path: "/encryption/recovery-key", body: { password: PASSWORD } });
    expect((await loadSession(s.id))?.recoveryKey).toBe(KEY);
    for (const k of await raw.keys("*")) expect((await raw.getBuffer(k))?.toString("latin1") ?? "").not.toContain(KEY);

    const confirmed = await confirmRoute.POST(request("POST", "/mailapi/encryption/recovery-key/confirm", s.csrf, {}));
    expect(confirmed.status).toBe(200);
    expect((await loadSession(s.id))?.recoveryKey).toBeUndefined();
    // The session itself carries on unchanged.
    expect(await loadSession(s.id)).toMatchObject({ address: ADDRESS, password: PASSWORD, csrf: s.csrf });
  });

  it("unlocks with the recovery key, and hands a minted session's credential over so it can open the key too", async () => {
    const plain = await signedIn();
    apiState.handler = () => STATUS;
    await recoverRoute.POST(request("POST", "/mailapi/encryption/recover", plain.csrf, { recoveryKey: ` ${KEY} `, password: PASSWORD }));
    expect(apiState.calls.at(-1)?.body).toEqual({ recoveryKey: KEY, password: PASSWORD });
    expect(imap.closed).toEqual([plain.id]);

    const minted = await signedIn({ credentialId: "0b6c1f4e-3a44-4b8e-9b55-2f9a3c1d7e10", password: "minted-secret" });
    await recoverRoute.POST(request("POST", "/mailapi/encryption/recover", minted.csrf, { recoveryKey: KEY, password: PASSWORD }));
    expect(apiState.calls.at(-1)?.body).toEqual({ recoveryKey: KEY, password: PASSWORD, sessionCredential: "minted-secret" });

    const missing = await recoverRoute.POST(request("POST", "/mailapi/encryption/recover", minted.csrf, { recoveryKey: "", password: PASSWORD }));
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.fields.recoveryKey).toBeTruthy();
  });

  it("passes the API's field messages through, so the right box shows them", async () => {
    const s = await signedIn();
    apiState.handler = () => {
      throw new InternalApiError(400, "validation_failed", "Some of the details are not valid.", 400, { recoveryKey: "This recovery key does not match." });
    };
    const res = await recoverRoute.POST(request("POST", "/mailapi/encryption/recover", s.csrf, { recoveryKey: KEY, password: PASSWORD }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.fields).toEqual({ recoveryKey: "This recovery key does not match." });
  });

  it("only starts over when the person confirmed, and shows the new recovery key", async () => {
    const s = await signedIn();
    const unconfirmed = await startOverRoute.POST(request("POST", "/mailapi/encryption/start-over", s.csrf, { password: PASSWORD, confirm: false }));
    expect(unconfirmed.status).toBe(400);
    expect(apiState.calls).toEqual([]);
    apiState.handler = () => ({ recoveryKey: KEY, foldersNotRenewed: [] });
    const res = await startOverRoute.POST(request("POST", "/mailapi/encryption/start-over", s.csrf, { password: PASSWORD, confirm: true }));
    expect(await res.json()).toEqual({ recoveryKey: KEY, foldersNotRenewed: [] });
    expect((await loadSession(s.id))?.recoveryKey).toBe(KEY);
    expect(imap.closed).toEqual([s.id]);
  });

  it("encrypts existing mail with the password typed for it", async () => {
    const s = await signedIn();
    apiState.handler = () => ({ ...STATUS, existingMail: { state: "running" } });
    const res = await existingRoute.POST(request("POST", "/mailapi/encryption/existing-mail", s.csrf, { password: PASSWORD }));
    expect(res.status).toBe(200);
    expect(apiState.calls[0]).toMatchObject({ path: "/encryption/existing-mail", body: { credential: PASSWORD } });
  });

  it("refuses a change without the page's token, before asking the API", async () => {
    await signedIn();
    const wrongToken = await recoveryRoute.POST(request("POST", "/mailapi/encryption/recovery-key", "not-the-token", { password: PASSWORD }));
    expect(wrongToken.status).toBe(403);
    expect(apiState.calls).toEqual([]);
  });
});

describe("changing the password", () => {
  it("keeps the session working with the new password", async () => {
    const s = await signedIn();
    apiState.handler = () => ({ ok: true });
    const res = await passwordRoute.POST(request("POST", "/mailapi/account/password", s.csrf, { currentPassword: PASSWORD, newPassword: "a-new-password-1" }));
    expect(res.status).toBe(200);
    expect(apiState.calls).toEqual([expect.objectContaining({ path: "/account/password", body: { currentPassword: PASSWORD, newPassword: "a-new-password-1" } })]);
    expect(await loadSession(s.id)).toMatchObject({ password: "a-new-password-1", csrf: s.csrf });
    expect(imap.closed).toEqual([s.id]);
  });

  it("gets a new webmail credential when the organisation requires app passwords", async () => {
    const s = await signedIn({ credentialId: "0b6c1f4e-3a44-4b8e-9b55-2f9a3c1d7e10", password: "old-minted-secret" });
    const NEW = { id: "0b6c1f4e-3a44-4b8e-9b55-2f9a3c1d7e11", secret: "new-minted-secret", expiresAt: "2027-01-10T00:00:00.000Z" };
    apiState.handler = (call) => {
      if (call.path === "/identity/webmail-credentials") {
        imap.accepted.set(ADDRESS, NEW.secret);
        return NEW;
      }
      return { ok: true };
    };
    const res = await passwordRoute.POST(request("POST", "/mailapi/account/password", s.csrf, { currentPassword: PASSWORD, newPassword: "a-new-password-1" }));
    expect(res.status).toBe(200);
    expect(apiState.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /account/password",
      "DELETE /identity/webmail-credentials/0b6c1f4e-3a44-4b8e-9b55-2f9a3c1d7e10",
      "POST /identity/webmail-credentials",
    ]);
    expect(apiState.calls[2]?.body).toEqual({ password: "a-new-password-1" });
    expect(await loadSession(s.id)).toMatchObject({ password: NEW.secret, credentialId: NEW.id });
  });

  it("leaves the session alone when the current password is wrong", async () => {
    const s = await signedIn();
    apiState.handler = () => {
      throw new InternalApiError(400, "validation_failed", "Some of the details are not valid.", 400, { currentPassword: "This is not your current password." });
    };
    const res = await passwordRoute.POST(request("POST", "/mailapi/account/password", s.csrf, { currentPassword: "wrong-wrong-1", newPassword: "a-new-password-1" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.fields.currentPassword).toBeTruthy();
    expect((await loadSession(s.id))?.password).toBe(PASSWORD);
  });
});

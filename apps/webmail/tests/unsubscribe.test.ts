import { EventEmitter } from "node:events";
import type http from "node:http";
import type { ImapFlow } from "imapflow";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuiltMessage } from "@/lib/server/compose";
import type { HttpsRequest } from "@/lib/server/ssrf";
import { listUnsubscribeUris, parseMailto, unsubscribePlan } from "@/lib/server/unsubscribe";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";
import { makeRequest, READ_ONLY_MAILBOX, send, startApiStub, WRITABLE_MAILBOX, type ApiStub } from "./helpers/routes";

const state = vi.hoisted(() => ({
  cookie: "",
  fake: null as unknown as { runner: <R>(fn: (c: ImapFlow) => Promise<R>) => Promise<R> },
  sent: [] as Array<{ from: string; recipients: string[]; wire: string }>,
  posted: [] as string[],
  postError: null as Error | null,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "rexo_mail_session" && state.cookie ? { name, value: state.cookie } : undefined), set: () => {} }),
}));
vi.mock("@/lib/server/imap", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/imap")>();
  return { ...real, withImap: <R>(_s: unknown, fn: (c: ImapFlow) => Promise<R>) => state.fake.runner(fn) };
});
vi.mock("@/lib/server/compose", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/compose")>();
  return {
    ...real,
    sendMessage: async (_session: unknown, built: BuiltMessage) => {
      state.sent.push({ from: built.from, recipients: built.recipients, wire: built.wire.toString("utf8") });
    },
  };
});
vi.mock("@/lib/server/ssrf", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/ssrf")>();
  return {
    ...real,
    postOneClick: async (url: string) => {
      state.posted.push(url);
      if (state.postError) throw state.postError;
    },
  };
});

/* ------------------------------ Parsing ------------------------------ */

describe("reading List-Unsubscribe", () => {
  it("picks one-click over HTTPS first, then mail, then a page", () => {
    const both = "<mailto:leave@list.example.com?subject=unsubscribe>, <https://list.example.com/u/abc>";
    expect(unsubscribePlan(both, "List-Unsubscribe=One-Click")).toEqual({ method: "one-click", url: "https://list.example.com/u/abc" });
    expect(unsubscribePlan(both, "")).toEqual({ method: "mailto", to: "leave@list.example.com", subject: "unsubscribe", body: "Unsubscribe" });
    expect(unsubscribePlan("<https://list.example.com/u/abc>", "")).toEqual({ method: "link", url: "https://list.example.com/u/abc" });
    expect(unsubscribePlan("", "List-Unsubscribe=One-Click")).toBeNull();
  });

  it("never offers plain http, private addresses or odd schemes", () => {
    expect(unsubscribePlan("<http://list.example.com/u>", "List-Unsubscribe=One-Click")).toBeNull();
    for (const uri of ["https://127.0.0.1/u", "https://10.0.0.8/u", "https://localhost/u", "https://[::1]/u", "https://169.254.169.254/latest", "https://redis/u", "javascript:alert(1)", "https://a.example.com:8443/u"]) {
      expect(unsubscribePlan(`<${uri}>`, "List-Unsubscribe=One-Click"), uri).toBeNull();
    }
  });

  it("removes folding whitespace and caps the number of URIs", () => {
    expect(listUnsubscribeUris("<https://list.example.com/u/\r\n  abc>")).toEqual(["https://list.example.com/u/abc"]);
    expect(listUnsubscribeUris(Array.from({ length: 9 }, (_v, i) => `<https://x${i}.example.com/>`).join(","))).toHaveLength(5);
  });
});

describe("mailto unsubscribe", () => {
  it("sends only to the one address in the header, ignoring other recipients in the URL", () => {
    expect(parseMailto("mailto:leave@list.example.com?to=victim@example.org&cc=a@b.example&bcc=c@d.example&subject=stop")).toEqual({
      to: "leave@list.example.com",
      subject: "stop",
      body: "Unsubscribe",
    });
    expect(parseMailto("mailto:a@list.example.com,b@list.example.com")).toBeNull();
    expect(parseMailto("mailto:a@list.example.com%2Cb@list.example.com")).toBeNull();
    expect(parseMailto("mailto:not-an-address")).toBeNull();
    expect(parseMailto("mailto:a%0D%0ABcc:%20x@evil.example@list.example.com")).toBeNull();
  });

  it("keeps the subject on one line and caps subject and body", () => {
    const parsed = parseMailto(`mailto:leave@list.example.com?subject=hi%0D%0ABcc:%20victim@example.org&body=${"a".repeat(5000)}%0D%0Aline`);
    expect(parsed?.subject).toBe("hi Bcc: victim@example.org");
    expect(parsed?.subject).not.toMatch(/[\r\n]/);
    expect(parsed?.body.length).toBe(2000);
    expect(parseMailto(`mailto:leave@list.example.com?subject=${"s".repeat(500)}`)?.subject.length).toBe(200);
    expect(parseMailto("mailto:leave@list.example.com?subject=%E0%A4%A")?.subject).toBe("Unsubscribe");
  });
});

/* ---------------------------- One-click POST ---------------------------- */

interface Recorded {
  url: string;
  options: http.RequestOptions;
  body: string;
}

/** A stand-in for https.request that records what would be sent and answers with `status`. */
function fakeRequest(status: number, recorded: Recorded[], options: { hang?: boolean; location?: string } = {}): HttpsRequest {
  return ((url: URL, opts: http.RequestOptions, callback: (res: http.IncomingMessage) => void) => {
    const req = new EventEmitter() as EventEmitter & { end: (body?: string) => void; destroy: () => void };
    const entry: Recorded = { url: url.toString(), options: opts, body: "" };
    recorded.push(entry);
    req.destroy = () => {};
    req.end = (body?: string) => {
      entry.body = body ?? "";
      if (options.hang) return;
      setImmediate(() => {
        const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string>; resume: () => void; destroy: () => void };
        res.statusCode = status;
        res.headers = options.location ? { location: options.location } : {};
        res.resume = () => {};
        res.destroy = () => {};
        callback(res as unknown as http.IncomingMessage);
        res.emit("end");
      });
    };
    return req as unknown as http.ClientRequest;
  }) as unknown as HttpsRequest;
}

describe("postOneClick", () => {
  const publicResolver = async () => [{ address: "93.184.216.34", family: 4 as const }];

  it("sends a single POST with the RFC 8058 body, pinned to the checked address, without cookies", async () => {
    const { postOneClick } = await vi.importActual<typeof import("@/lib/server/ssrf")>("@/lib/server/ssrf");
    const recorded: Recorded[] = [];
    await postOneClick("https://list.example.com/u/abc", { resolver: publicResolver, request: fakeRequest(200, recorded) });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.options.method).toBe("POST");
    expect(recorded[0]!.body).toBe("List-Unsubscribe=One-Click");
    const headers = recorded[0]!.options.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("cookie");
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("referer");
    expect(recorded[0]!.options.agent).toBe(false);
    // The connection goes to the address that was checked, whatever the name resolves to later.
    const looked = await new Promise<string>((resolve) => (recorded[0]!.options.lookup as unknown as (h: string, o: object, cb: (e: null, a: string) => void) => void)("list.example.com", {}, (_e, a) => resolve(a)));
    expect(looked).toBe("93.184.216.34");
  });

  it("never follows a redirect, and reports other answers as failures", async () => {
    const { postOneClick, UnsafeUrlError } = await vi.importActual<typeof import("@/lib/server/ssrf")>("@/lib/server/ssrf");
    const recorded: Recorded[] = [];
    await expect(postOneClick("https://list.example.com/u", { resolver: publicResolver, request: fakeRequest(302, recorded, { location: "http://127.0.0.1/admin" }) })).rejects.toThrow(UnsafeUrlError);
    expect(recorded.map((r) => r.url)).toEqual(["https://list.example.com/u"]);
    await expect(postOneClick("https://list.example.com/u", { resolver: publicResolver, request: fakeRequest(500, recorded) })).rejects.toThrow(UnsafeUrlError);
  });

  it("gives up after the time limit", async () => {
    const { postOneClick } = await vi.importActual<typeof import("@/lib/server/ssrf")>("@/lib/server/ssrf");
    const started = Date.now();
    await expect(postOneClick("https://list.example.com/u", { resolver: publicResolver, timeoutMs: 50, request: fakeRequest(200, [], { hang: true }) })).rejects.toThrow(/too long/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("never reaches private, loopback or link-local addresses, by address or by name, nor plain http", async () => {
    const { postOneClick, UnsafeUrlError } = await vi.importActual<typeof import("@/lib/server/ssrf")>("@/lib/server/ssrf");
    const recorded: Recorded[] = [];
    const request = fakeRequest(200, recorded);
    for (const url of ["https://127.0.0.1/u", "https://10.1.2.3/u", "https://169.254.169.254/latest/meta-data/", "https://[::1]/u", "https://[fe80::1]/u", "https://localhost/u", "https://dovecot/u", "http://list.example.com/u", "https://list.example.com:8443/u"]) {
      await expect(postOneClick(url, { resolver: publicResolver, request }), url).rejects.toThrow(UnsafeUrlError);
    }
    for (const address of ["127.0.0.1", "10.0.0.8", "172.17.0.2", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
      await expect(postOneClick("https://rebind.example.com/u", { resolver: async () => [{ address, family: address.includes(":") ? 6 : 4 }], request }), address).rejects.toThrow(UnsafeUrlError);
    }
    expect(recorded).toEqual([]);
  });
});

/* ------------------------------- The route ------------------------------- */

describe("POST /mailapi/unsubscribe", () => {
  let redis: TestRedis;
  let raw: Redis;
  let api: ApiStub;
  let csrf = "";
  let fake: FakeImap;
  const route = () => import("@/app/mailapi/unsubscribe/route");
  const post = async (body: unknown, csrfOverride?: string | null) => send<{ result?: string; url?: string }>((await route()).POST, makeRequest("POST", "/mailapi/unsubscribe", body, csrf, { csrf: csrfOverride }));

  beforeAll(async () => {
    redis = await startRedis();
    process.env.REDIS_URL = redis.url;
    process.env.REXO_SECRET_KEY = TEST_SECRET;
    raw = new Redis(redis.url);
    api = await startApiStub();
    process.env.REXO_API_INTERNAL_URL = api.url;
    process.env.REXO_INTERNAL_TOKEN = "i".repeat(64);
  });

  afterAll(async () => {
    const { closeRedis } = await import("@/lib/server/redis");
    await closeRedis();
    await raw.quit();
    await api.stop();
    await redis.stop();
  });

  beforeEach(async () => {
    await raw.flushall();
    state.sent = [];
    state.posted = [];
    state.postError = null;
    fake = new FakeImap([
      {
        path: "INBOX",
        messages: [
          msg(1, "2026-12-01T10:00:00Z", { headers: { "List-Unsubscribe": "<https://list.example.com/u/1>, <mailto:leave@list.example.com>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } }),
          msg(2, "2026-12-01T10:00:00Z", { headers: { "List-Unsubscribe": "<mailto:leave@list.example.com?subject=stop%0D%0ABcc:%20victim@example.org&body=bye&cc=other@example.org>" } }),
          msg(3, "2026-12-01T10:00:00Z", { headers: { "List-Unsubscribe": "<https://list.example.com/prefs>" } }),
          msg(4, "2026-12-01T10:00:00Z"),
        ],
      },
      { path: "Shared/support@example.org/INBOX", messages: [msg(5, "2026-12-01T10:00:00Z", { headers: { "List-Unsubscribe": "<https://list.example.com/u/5>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } })] },
      { path: "Shared/team@example.org/INBOX", messages: [msg(6, "2026-12-01T10:00:00Z", { headers: { "List-Unsubscribe": "<mailto:leave@list.example.com>" } })] },
    ]);
    fake.namespaces = { personal: [{ prefix: "", delimiter: "/" }], other: [{ prefix: "Shared/", delimiter: "/" }], shared: false };
    state.fake = fake;
    api.answer = (path) => (path === "/sharing/mailboxes" ? { status: 200, body: { items: [READ_ONLY_MAILBOX, WRITABLE_MAILBOX] } } : { status: 404, body: {} });
    const { createSession } = await import("@/lib/server/session");
    const session = await createSession("hana@example.org", "hana-password");
    state.cookie = session.id;
    csrf = session.csrf;
  });

  it("uses one-click when offered", async () => {
    const res = await post({ folder: "INBOX", uid: 1 });
    expect([res.status, res.body]).toEqual([200, { result: "done" }]);
    expect(state.posted).toEqual(["https://list.example.com/u/1"]);
    expect(state.sent).toEqual([]);
  });

  it("reports a one-click the sender's server did not confirm", async () => {
    const { UnsafeUrlError } = await vi.importActual<typeof import("@/lib/server/ssrf")>("@/lib/server/ssrf");
    state.postError = new UnsafeUrlError("The sender's server answered with status 500.");
    const res = await post({ folder: "INBOX", uid: 1 });
    expect([res.status, res.body.error?.code]).toEqual([502, "unsubscribe_failed"]);
  });

  it("sends the unsubscribe mail only to the header's address, with no header injection", async () => {
    const res = await post({ folder: "INBOX", uid: 2 });
    expect([res.status, res.body]).toEqual([200, { result: "done" }]);
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]!.from).toBe("hana@example.org");
    expect(state.sent[0]!.recipients).toEqual(["leave@list.example.com"]);
    const headerBlock = state.sent[0]!.wire.split("\r\n\r\n")[0]!;
    expect(headerBlock).toMatch(/^Subject: stop Bcc: victim@example.org$/m);
    expect(headerBlock).not.toMatch(/^Bcc:/im);
    expect(headerBlock).not.toMatch(/^Cc:/im);
    expect(headerBlock).toMatch(/^To: leave@list.example.com$/m);
  });

  it("hands back the page to open for a link", async () => {
    const res = await post({ folder: "INBOX", uid: 3 });
    expect([res.status, res.body]).toEqual([200, { result: "open", url: "https://list.example.com/prefs" }]);
  });

  it("refuses a message without a way to unsubscribe, bad input and a missing CSRF token", async () => {
    expect((await post({ folder: "INBOX", uid: 4 })).status).toBe(400);
    expect((await post({ folder: "INBOX", uid: 99 })).status).toBe(404);
    expect((await post({ folder: "INBOX", uid: "x" })).status).toBe(400);
    expect((await post({ folder: "INBOX", uid: 1 }, null)).status).toBe(403);
    expect(state.posted).toEqual([]);
  });

  it("respects shared-mailbox rights and never mails from someone else's mailbox", async () => {
    const ro = await post({ folder: "Shared/support@example.org/INBOX", uid: 5 });
    expect([ro.status, ro.body.error?.code]).toEqual([403, "read_only"]);
    const mail = await post({ folder: "Shared/team@example.org/INBOX", uid: 6 });
    expect([mail.status, mail.body.error?.code]).toEqual([400, "unsubscribe_own_mailbox"]);
    expect(state.posted).toEqual([]);
    expect(state.sent).toEqual([]);
  });

  it("is limited per mailbox", async () => {
    for (let i = 0; i < 30; i += 1) expect((await post({ folder: "INBOX", uid: 1 })).status).toBe(200);
    const res = await post({ folder: "INBOX", uid: 1 });
    expect(res.status).toBe(429);
    expect(state.posted).toHaveLength(30);
  });
});

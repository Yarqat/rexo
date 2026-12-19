import fs from "node:fs";
import path from "node:path";
import type { ImapFlow } from "imapflow";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Label, MessageDetail, MessageList } from "@/lib/shared/types";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

/*
 * The newer mailbox routes (labels, notes, snooze, list filters, tracking,
 * message view) with two mailboxes signed in on one browser: each request
 * works on the mailbox the tab names, through the accounts resolver, and the
 * links the server writes into a message carry that choice too.
 */

const state = vi.hoisted(() => ({
  fakes: new Map<string, { runner: <R>(fn: (c: ImapFlow) => Promise<R>) => Promise<R> }>(),
  api: [] as Array<{ address: string; path: string }>,
  tracked: new Map<string, string[]>(),
}));
const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.get(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
  }),
}));
vi.mock("@/lib/server/imap", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/imap")>();
  return {
    ...real,
    withImap: <R>(session: { address: string }, fn: (c: ImapFlow) => Promise<R>) => {
      const fake = state.fakes.get(session.address);
      if (!fake) throw new Error(`no mailbox for ${session.address}`);
      return fake.runner(fn);
    },
  };
});
vi.mock("@/lib/server/internal-api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/server/internal-api")>();
  return {
    ...actual,
    internalApi: vi.fn(async (address: string, apiPath: string) => {
      state.api.push({ address, path: apiPath });
      if (apiPath === "/tracking") return { items: [] };
      if (apiPath === "/tracking/ids") return { messageIds: state.tracked.get(address) ?? [] };
      throw new actual.InternalApiError(503, "unavailable", "Not here.", 0);
    }),
  };
});

const { closeRedis } = await import("@/lib/server/redis");
const { createSession, SESSION_COOKIE } = await import("@/lib/server/session");
const { ACCOUNTS_COOKIE, ACCOUNT_HEADER, encodeAccountList } = await import("@/lib/server/accounts");
const { setTrackedLookup } = await import("@/lib/server/tracked-lookup");
const { apiTrackedLookup } = await import("@/lib/server/tracking");

const ORIGIN = "https://mail.example.org";
const HANA = "hana@example.org";
const LUKAS = "lukas@example.org";
const MIRA = "mira@example.org";

let server: TestRedis;
let raw: Redis;
const csrf = new Map<string, string>();

beforeAll(async () => {
  server = await startRedis();
  process.env.REDIS_URL = server.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  raw = new Redis(server.url);
});

afterAll(async () => {
  setTrackedLookup(null);
  await closeRedis();
  await raw.quit();
  await server.stop();
});

const remote = "https://cdn.example.net/hero.png";
const html = `<p>Plans attached.</p><img src="cid:photo@example.org"><img src="${remote}">`;
const related = {
  type: "multipart/related",
  childNodes: [
    { part: "1", type: "text/html", encoding: "7bit", size: html.length, parameters: { charset: "utf-8" } },
    { part: "2", type: "image/png", encoding: "base64", size: 400, id: "<photo@example.org>" },
  ],
};

beforeEach(async () => {
  await raw.flushall();
  jar.clear();
  csrf.clear();
  state.api = [];
  state.tracked.clear();
  setTrackedLookup(apiTrackedLookup);
  state.fakes.set(HANA, new FakeImap([{ path: "INBOX", messages: [msg(1, "2026-12-01T10:00:00Z", { subject: "For Hana" })] }, { path: "Sent", specialUse: "\\Sent", messages: [] }]));
  state.fakes.set(
    LUKAS,
    new FakeImap([
      {
        path: "INBOX",
        messages: [
          msg(1, "2026-12-01T10:00:00Z", { subject: "Back again", flags: ["\\Seen", "$RexoSnoozed", "$rexo_abcd1234", "$rexo_gone0000", "$Forwarded", "NonJunk"] }),
          msg(2, "2026-12-02T10:00:00Z", {
            subject: "Design review",
            structure: {
              type: "multipart/mixed",
              childNodes: [
                { part: "1", type: "text/plain", encoding: "7bit", size: 10, parameters: { charset: "utf-8" } },
                { part: "2", type: "text/calendar", encoding: "7bit", size: 900, parameters: { method: "REQUEST" } },
              ],
            },
          }),
          msg(3, "2026-12-03T10:00:00Z", {
            subject: "Booking",
            structure: {
              type: "multipart/mixed",
              childNodes: [
                { part: "1", type: "text/plain", encoding: "7bit", size: 10, parameters: { charset: "utf-8" } },
                { part: "2", type: "application/octet-stream", encoding: "base64", size: 900, disposition: "attachment", dispositionParameters: { filename: "booking.ICS" } },
              ],
            },
          }),
          msg(4, "2026-12-04T10:00:00Z", { subject: "Pictures", from: [{ name: "Priya", address: "priya@example.net" }], text: html, structure: related }),
        ],
      },
      { path: "Sent", specialUse: "\\Sent", messages: [msg(7, "2026-12-05T10:00:00Z", { subject: "Proposal", messageId: "<proposal@example.org>" }), msg(8, "2026-12-05T11:00:00Z", { subject: "Other" })] },
    ]),
  );
  const hana = await createSession(HANA, "hana-password");
  const lukas = await createSession(LUKAS, "lukas-password");
  csrf.set(HANA, hana.csrf);
  csrf.set(LUKAS, lukas.csrf);
  // Hana is active in the cookie; Lukas is signed in too.
  jar.set(SESSION_COOKIE, hana.id);
  jar.set(ACCOUNTS_COOKIE, encodeAccountList([hana.id, lukas.id]));
  // Lukas has one label; "gone0000" was deleted.
  await raw.hset("rexo:webmail:labels:lukas@example.org", "abcd1234", JSON.stringify({ id: "abcd1234", name: "Clients", color: "mint", createdAt: 1 }));
});

function call(method: string, url: string, init: { account?: string; body?: unknown; as?: string } = {}): Request {
  const headers: Record<string, string> = { "x-forwarded-host": "mail.example.org" };
  if (init.account) headers[ACCOUNT_HEADER] = init.account;
  if (method !== "GET") {
    headers.origin = ORIGIN;
    headers["x-rexo-csrf"] = csrf.get(init.as ?? init.account ?? HANA) ?? "";
  }
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new Request(`${ORIGIN}${url}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

async function body<T>(res: Response | Promise<Response>): Promise<{ status: number; body: T & { error?: { code: string } } }> {
  const r = await res;
  return { status: r.status, body: (await r.json()) as T & { error?: { code: string } } };
}

describe("every /mailapi route chooses its mailbox through the accounts resolver", () => {
  it("wraps every route handler in authed(), apart from sign-in and the health check", () => {
    const root = path.join(__dirname, "..", "src", "app", "mailapi");
    const open = new Set(["health/route.ts", "auth/login/route.ts", "auth/passkey/route.ts"]);
    const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts")).map((f) => f.split(path.sep).join("/"));
    expect(files.length).toBeGreaterThan(60);
    const unwrapped: string[] = [];
    for (const file of files) {
      if (open.has(file)) continue;
      const source = fs.readFileSync(path.join(root, file), "utf8");
      for (const m of source.matchAll(/export\s+(?:const|async function|function)\s+(GET|POST|PUT|PATCH|DELETE)\b\s*(=?)\s*([^\n]*)/g)) {
        if (m[2] !== "=" || !/^authed\(/.test(m[3]!.trim())) unwrapped.push(`${file} ${m[1]}`);
      }
      // Nothing may read the session cookie itself and bypass the tab's choice.
      if (/loadSession\(|SESSION_COOKIE|currentSession\(\)/.test(source)) unwrapped.push(`${file} reads the session directly`);
    }
    expect(unwrapped).toEqual([]);
  });

  it("keeps labels and notes per mailbox, by the tab's header or ?account=", async () => {
    const labels = await import("@/app/mailapi/labels/route");
    const created = await body<Label>(labels.POST(call("POST", "/mailapi/labels", { account: LUKAS, body: { name: "Lukas only", color: "sky" } })));
    expect(created.status).toBe(201);
    expect((await body<{ items: Label[] }>(labels.GET(call("GET", "/mailapi/labels")))).body.items).toEqual([]);
    expect((await body<{ items: Label[] }>(labels.GET(call("GET", "/mailapi/labels", { account: LUKAS })))).body.items.map((l) => l.name).sort()).toEqual(["Clients", "Lukas only"]);
    expect((await body<{ items: Label[] }>(labels.GET(call("GET", `/mailapi/labels?account=${encodeURIComponent(LUKAS)}`)))).body.items).toHaveLength(2);
    // Lukas's token does not work for Hana's mailbox, and the other way round.
    expect((await labels.POST(call("POST", "/mailapi/labels", { account: LUKAS, as: HANA, body: { name: "x", color: "sky" } }))).status).toBe(403);

    const notes = await import("@/app/mailapi/notes/route");
    expect((await notes.PUT(call("PUT", "/mailapi/notes", { account: LUKAS, body: { messageId: "<m1@fake.example>", note: "Call back" } }))).status).toBe(200);
    expect((await body<{ note: string | null }>(notes.GET(call("GET", "/mailapi/notes?messageId=%3Cm1%40fake.example%3E")))).body.note).toBeNull();
    expect((await body<{ note: string | null }>(notes.GET(call("GET", "/mailapi/notes?messageId=%3Cm1%40fake.example%3E", { account: LUKAS })))).body.note).toBe("Call back");
  });

  it("refuses a mailbox that is not signed in on this browser instead of falling back", async () => {
    const snooze = await import("@/app/mailapi/snooze/route");
    const res = await body(snooze.GET(call("GET", "/mailapi/snooze", { account: MIRA })));
    expect([res.status, res.body.error?.code]).toEqual([401, "account_signed_out"]);
    const tracking = await import("@/app/mailapi/tracking/route");
    expect((await tracking.GET(call("GET", "/mailapi/tracking?messageIds=a@example.org", { account: MIRA }))).status).toBe(401);
    expect(state.api).toEqual([]);
  });

  it("asks the API about the named mailbox's tracking only", async () => {
    const tracking = await import("@/app/mailapi/tracking/route");
    expect((await tracking.GET(call("GET", "/mailapi/tracking?messageIds=a@example.org", { account: LUKAS }))).status).toBe(200);
    expect(state.api).toEqual([{ address: LUKAS, path: "/tracking" }]);
  });
});

describe("the message list", () => {
  const list = async (query: string, account?: string) => (await body<MessageList>((await import("@/app/mailapi/messages/route")).GET(call("GET", `/mailapi/messages?${query}`, { account })))).body;

  it("lists the named mailbox's mail with webmail's keywords, never system flags, and marks invitations", async () => {
    expect((await list("folder=INBOX")).items.map((m) => m.subject)).toEqual(["For Hana"]);
    const items = (await list("folder=INBOX", LUKAS)).items;
    const bySubject = new Map(items.map((m) => [m.subject, m]));
    // The deleted label's keyword is left out, as its label is.
    expect(bySubject.get("Back again")?.keywords).toEqual(["$RexoSnoozed", "$rexo_abcd1234"]);
    expect(bySubject.get("Back again")?.labels).toEqual(["abcd1234"]);
    expect(bySubject.get("Design review")?.keywords).toBeUndefined();
    expect(bySubject.get("Design review")?.isInvitation).toBe(true);
    expect(bySubject.get("Booking")?.isInvitation).toBe(true);
    expect(bySubject.get("Back again")?.isInvitation).toBeUndefined();
    for (const m of items) expect((m.keywords ?? []).some((k) => k.startsWith("\\"))).toBe(false);
  });

  it("connects the Tracked filter to the API's tracked messages of that mailbox", async () => {
    state.tracked.set(LUKAS, ["proposal@example.org"]);
    expect((await list("folder=Sent&filter=tracked", LUKAS)).items.map((m) => m.subject)).toEqual(["Proposal"]);
    expect(state.api).toContainEqual({ address: LUKAS, path: "/tracking/ids" });
    expect((await list("folder=Sent&filter=tracked")).items).toEqual([]);
    expect(state.api).toContainEqual({ address: HANA, path: "/tracking/ids" });
  });
});

describe("links in a message", () => {
  const view = async (query: string, account?: string) => (await body<MessageDetail>((await import("@/app/mailapi/message/route")).GET(call("GET", `/mailapi/message?${query}`, { account })))).body;

  it("carry ?account= for pictures and inline parts when the tab named a mailbox", async () => {
    const detail = await view("folder=INBOX&uid=4&images=1", LUKAS);
    const sources = [...(detail.html ?? "").matchAll(/src="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));
    expect(sources).toHaveLength(2);
    expect(sources[0]).toMatch(/^\/mailapi\/attachment\?folder=INBOX&uid=4&cid=photo%40example\.org&account=lukas%40example\.org$/);
    expect(sources[1]).toMatch(/^\/mailapi\/image\?u=.+&s=[^&]+&account=lukas%40example\.org$/);
    // Taken from ?account= the same way, as an image request in another tab would send it.
    const byQuery = await view(`folder=INBOX&uid=4&images=1&account=${encodeURIComponent(LUKAS)}`);
    expect(byQuery.html).toContain("account=lukas%40example.org");
  });

  it("carry no account when the request used the browser's active mailbox", async () => {
    const lukasActive = await createSession(LUKAS, "lukas-password");
    jar.set(SESSION_COOKIE, lukasActive.id);
    jar.set(ACCOUNTS_COOKIE, encodeAccountList([lukasActive.id]));
    const detail = await view("folder=INBOX&uid=4&images=1");
    expect(detail.html).toContain("/mailapi/image?u=");
    expect(detail.html).toContain("cid=photo%40example.org");
    expect(detail.html).not.toContain("account=");
  });
});

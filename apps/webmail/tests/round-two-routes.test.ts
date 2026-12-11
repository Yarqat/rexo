import type { ImapFlow } from "imapflow";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageList } from "@/lib/shared/types";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";
import { makeRequest, READ_ONLY_MAILBOX, send, startApiStub, WRITABLE_MAILBOX, type ApiStub, type CallOptions } from "./helpers/routes";

/** Pins, notes, the new filters, search syntax, follow-ups, the attachments view and storage, through the routes. */

const state = vi.hoisted(() => ({ cookie: "", fake: null as unknown as { runner: <R>(fn: (c: ImapFlow) => Promise<R>) => Promise<R> } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "rexo_mail_session" && state.cookie ? { name, value: state.cookie } : undefined), set: () => {} }),
}));
vi.mock("@/lib/server/imap", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/imap")>();
  return { ...real, withImap: <R>(_s: unknown, fn: (c: ImapFlow) => Promise<R>) => state.fake.runner(fn) };
});

const ADDRESS = "hana@example.org";
let redis: TestRedis;
let raw: Redis;
let api: ApiStub;
let csrf = "";
let fake: FakeImap;
const recent = (daysAgo: number) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
const pdf = (size: number) => ({
  type: "multipart/mixed",
  childNodes: [
    { part: "1", type: "text/plain", encoding: "7bit", size: 10, parameters: { charset: "utf-8" } },
    { part: "2", type: "application/pdf", encoding: "7bit", size, disposition: "attachment", dispositionParameters: { filename: "plan.pdf" } },
  ],
});
const photo = {
  type: "multipart/mixed",
  childNodes: [
    { part: "1", type: "text/plain", encoding: "7bit", size: 10, parameters: { charset: "utf-8" } },
    { part: "2", type: "image/jpeg", encoding: "7bit", size: 3000, disposition: "attachment", dispositionParameters: { filename: "beach.jpg" } },
  ],
};

function mailbox(): FakeImap {
  const imap = new FakeImap([
    {
      path: "INBOX",
      messages: [
        msg(1, recent(30), { from: [{ address: "old@example.com" }] }),
        msg(2, recent(2), { from: [{ name: "Amara", address: "amara@example.com" }], subject: "Lease", text: "x".repeat(5000), structure: pdf(5000), headers: { "Content-Type": "multipart/mixed" } }),
        msg(3, recent(1), { from: [{ address: "news@shop.example" }], headers: { "List-Id": "<shop.example>" } }),
        msg(4, recent(1), { from: [{ address: ADDRESS }] }),
        msg(5, recent(1), { from: [{ address: "lukas@example.com" }], flags: ["\\Answered"], text: "y".repeat(800), structure: photo, headers: { "Content-Type": "multipart/mixed" } }),
        msg(6, recent(0), { from: [{ address: "zoe@example.com" }], subject: "Pinned soon" }),
      ],
    },
    { path: "Archive", specialUse: "\\Archive", messages: [msg(1, recent(3), { from: [{ address: "amara@example.com" }], text: "z".repeat(9000), structure: pdf(9000), headers: { "Content-Type": "multipart/mixed" } })] },
    { path: "Sent", specialUse: "\\Sent", messages: [msg(1, recent(1), { from: [{ address: ADDRESS }], to: [{ address: "lukas@example.com" }], subject: "Proposal", messageId: "<proposal@example.org>" })] },
    { path: "Shared/team@example.org/INBOX", messages: [msg(9, recent(1))] },
    { path: "Shared/support@example.org/INBOX", messages: [msg(10, recent(1))] },
  ]);
  imap.namespaces = { personal: [{ prefix: "", delimiter: "/" }], other: [{ prefix: "Shared/", delimiter: "/" }], shared: false };
  return imap;
}

async function call<T = Record<string, unknown>>(handler: (r: Request) => Promise<Response>, method: string, path: string, body?: unknown, options?: CallOptions) {
  return send<T>(handler, makeRequest(method, path, body, csrf, options));
}
const list = async (query: string) => (await call<MessageList>((await import("@/app/mailapi/messages/route")).GET, "GET", `/mailapi/messages?${query}`)).body;
const act = async (body: unknown, options?: CallOptions) => call<{ undoId?: string }>((await import("@/app/mailapi/messages/action/route")).POST, "POST", "/mailapi/messages/action", body, options);

beforeAll(async () => {
  redis = await startRedis();
  process.env.REDIS_URL = redis.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  raw = new Redis(redis.url);
  api = await startApiStub();
  api.answer = (path) => (path === "/sharing/mailboxes" ? { status: 200, body: { items: [READ_ONLY_MAILBOX, WRITABLE_MAILBOX] } } : { status: 404, body: {} });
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
  fake = mailbox();
  state.fake = fake;
  const { createSession } = await import("@/lib/server/session");
  const session = await createSession(ADDRESS, "pw");
  state.cookie = session.id;
  csrf = session.csrf;
});

describe("pin", () => {
  it("pins with a keyword, lists pinned first on page one only and once, and undoes", async () => {
    const pinned = await act({ folder: "INBOX", uids: [1], action: "pin" });
    expect(fake.folder("INBOX").messages[0]!.flags).toContain("$RexoPinned");
    const first = await list("folder=INBOX&pageSize=3");
    expect(first.items.map((m) => [m.uid, m.pinned])).toEqual([
      [1, true],
      [6, false],
      [5, false],
      [4, false],
    ]);
    const all = [...first.items, ...(await list("folder=INBOX&pageSize=3&page=2")).items].map((m) => m.uid);
    expect(all.filter((u) => u === 1)).toHaveLength(1);
    expect((await list("folder=INBOX&filter=pinned")).items.map((m) => m.uid)).toEqual([1]);
    expect((await list(`folder=INBOX&q=${encodeURIComponent("is:pinned")}`)).items.map((m) => m.uid)).toEqual([1]);

    await call((await import("@/app/mailapi/undo/route")).POST, "POST", "/mailapi/undo", { ids: [pinned.body.undoId] });
    expect(fake.folder("INBOX").messages[0]!.flags ?? []).not.toContain("$RexoPinned");
    await act({ folder: "INBOX", uids: [6], action: "pin" });
    expect((await act({ folder: "INBOX", uids: [6], action: "unpin" })).status).toBe(200);
    expect(fake.folder("INBOX").messages[5]!.flags).not.toContain("$RexoPinned");
  });

  it("respects shared-mailbox rights and CSRF", async () => {
    expect((await act({ folder: "Shared/support@example.org/INBOX", uids: [10], action: "pin" })).status).toBe(403);
    expect((await act({ folder: "Shared/team@example.org/INBOX", uids: [9], action: "pin" })).status).toBe(200);
    expect((await act({ folder: "INBOX", uids: [1], action: "pin" }, { csrf: null })).status).toBe(403);
  });
});

describe("new list filters", () => {
  it("needs-reply: unanswered, recent, not from yourself and not a newsletter", async () => {
    expect((await list("folder=INBOX&filter=needs-reply")).items.map((m) => m.uid)).toEqual([6, 2]);
  });

  it("waiting: sent messages with a follow-up", async () => {
    expect((await list("folder=Sent&filter=waiting")).items).toEqual([]);
    const post = (await import("@/app/mailapi/followups/route")).POST;
    const created = await call<{ id: string; messageId: string; to: string[]; status: string; dueAt: string }>(post, "POST", "/mailapi/followups", { folder: "Sent", uid: 1, days: 3 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ messageId: "proposal@example.org", to: ["lukas@example.com"], status: "waiting" });
    expect((await list("folder=Sent&filter=waiting")).items.map((m) => m.subject)).toEqual(["Proposal"]);

    const items = await call<{ items: Array<{ id: string }> }>((await import("@/app/mailapi/followups/route")).GET, "GET", "/mailapi/followups");
    expect(items.body.items.map((i) => i.id)).toEqual([created.body.id]);
    const del = (await import("@/app/mailapi/followups/[id]/route")).DELETE;
    expect((await call(del, "DELETE", `/mailapi/followups/${created.body.id}`)).status).toBe(200);
    expect((await call(del, "DELETE", `/mailapi/followups/${created.body.id}`)).status).toBe(404);
  });

  it("tracked: sent messages whose Message-ID the tracking lookup returns, for the signed-in mailbox", async () => {
    const { setTrackedLookup } = await import("@/lib/server/tracked-lookup");
    // The default knows of none.
    expect((await list("folder=Sent&filter=tracked")).items).toEqual([]);
    const asked: string[] = [];
    setTrackedLookup(async (session) => {
      asked.push(session.address);
      return new Set(["proposal@example.org", "<other@example.org>", 'bad"id@x']);
    });
    try {
      expect((await list("folder=Sent&filter=tracked")).items.map((m) => m.subject)).toEqual(["Proposal"]);
      expect(asked).toEqual([ADDRESS]);
      setTrackedLookup(async () => new Set());
      expect((await list("folder=Sent&filter=tracked")).items).toEqual([]);
    } finally {
      setTrackedLookup(null);
    }
  });

  it("checks follow-up input and keeps them to the person's own mailbox", async () => {
    const post = (await import("@/app/mailapi/followups/route")).POST;
    expect((await call(post, "POST", "/mailapi/followups", { folder: "Sent", uid: 1, days: 4 })).status).toBe(400);
    expect((await call(post, "POST", "/mailapi/followups", { folder: "Sent", uid: 99, days: 3 })).status).toBe(404);
    expect((await call(post, "POST", "/mailapi/followups", { folder: "Shared/team@example.org/INBOX", uid: 9, days: 3 })).status).toBe(400);
    expect((await call(post, "POST", "/mailapi/followups", { folder: "Sent", uid: 1, days: 3 }, { csrf: null })).status).toBe(403);
  });
});

describe("search syntax through the list", () => {
  it("applies keyed terms and label names, and parses for chips", async () => {
    expect((await list(`folder=INBOX&q=${encodeURIComponent("from:amara has:attachment")}`)).items.map((m) => m.uid)).toEqual([2]);
    expect((await list(`folder=INBOX&q=${encodeURIComponent("-has:attachment from:example.com")}`)).items.map((m) => m.uid)).toEqual([6, 1]);
    expect((await list(`folder=INBOX&q=${encodeURIComponent("larger:1k")}`)).items.map((m) => m.uid)).toEqual([2]);
    const label = await call<{ id: string }>((await import("@/app/mailapi/labels/route")).POST, "POST", "/mailapi/labels", { name: "Home", color: "sun" });
    await act({ folder: "INBOX", uids: [5], action: "label", labelId: label.body.id });
    expect((await list(`folder=INBOX&q=${encodeURIComponent("label:home")}`)).items.map((m) => m.uid)).toEqual([5]);
    expect((await list(`folder=INBOX&q=${encodeURIComponent("label:nothing")}`)).items).toEqual([]);

    const parse = (await import("@/app/mailapi/search/parse/route")).GET;
    const parsed = await call<{ terms: unknown[] }>(parse, "GET", `/mailapi/search/parse?q=${encodeURIComponent('from:amara -"old news" x:y')}`);
    expect(parsed.body.terms).toEqual([
      { field: "from", value: "amara", negated: false },
      { field: "phrase", value: "old news", negated: true },
      { field: "text", value: "x:y", negated: false },
    ]);
  });
});

describe("private notes", () => {
  it("saves, reads, marks the page with one call, and deletes with an empty note", async () => {
    const put = (await import("@/app/mailapi/notes/route")).PUT;
    const get = (await import("@/app/mailapi/notes/route")).GET;
    const saved = await call<{ note: string; updatedAt: string }>(put, "PUT", "/mailapi/notes", { messageId: "<m2@fake.example>", note: "  Call Amara back\r\non Monday " });
    expect(saved.body.note).toBe("Call Amara back\non Monday");
    expect((await call<{ note: string | null }>(get, "GET", "/mailapi/notes?messageId=m2%40fake.example")).body.note).toBe("Call Amara back\non Monday");
    const page = await list("folder=INBOX");
    expect(page.items.filter((m) => m.hasNote).map((m) => m.uid)).toEqual([2]);
    await call(put, "PUT", "/mailapi/notes", { messageId: "m2@fake.example", note: "" });
    expect((await call<{ note: string | null }>(get, "GET", "/mailapi/notes?messageId=m2%40fake.example")).body).toEqual({ note: null });
  });

  it("enforces size, count, message id shape and CSRF", async () => {
    const put = (await import("@/app/mailapi/notes/route")).PUT;
    expect((await call(put, "PUT", "/mailapi/notes", { messageId: "a@b", note: "x".repeat(2001) })).status).toBe(400);
    expect((await call(put, "PUT", "/mailapi/notes", { messageId: "a b@c", note: "x" })).status).toBe(400);
    expect((await call(put, "PUT", "/mailapi/notes", { messageId: "a@b", note: 5 })).status).toBe(400);
    expect((await call(put, "PUT", "/mailapi/notes", { messageId: "a@b", note: "x" }, { csrf: null })).status).toBe(403);
    const { MAX_NOTES } = await import("@/lib/server/notes");
    await raw.hset("rexo:webmail:notes:hana@example.org", Object.fromEntries(Array.from({ length: MAX_NOTES }, (_v, i) => [`n${i}@x`, JSON.stringify({ note: "x", updatedAt: 1 })])));
    expect((await call(put, "PUT", "/mailapi/notes", { messageId: "new@x", note: "x" })).status).toBe(409);
    expect((await call(put, "PUT", "/mailapi/notes", { messageId: "n1@x", note: "changed" })).status).toBe(200);
  });
});

describe("attachments view and storage", () => {
  it("lists real attachments from Inbox, Archive and Sent, newest first, by type and sender", async () => {
    const get = (await import("@/app/mailapi/attachments/route")).GET;
    const all = await call<{ items: Array<{ folder: string; uid: number; filename: string; contentType: string; from: { address: string } }>; hasMore: boolean }>(get, "GET", "/mailapi/attachments");
    expect(all.body.items.map((i) => [i.folder, i.uid, i.filename])).toEqual([
      ["INBOX", 5, "beach.jpg"],
      ["INBOX", 2, "plan.pdf"],
      ["Archive", 1, "plan.pdf"],
    ]);
    expect(all.body.hasMore).toBe(false);
    const pdfs = await call<{ items: Array<{ uid: number }> }>(get, "GET", "/mailapi/attachments?type=pdf&from=amara");
    expect(pdfs.body.items).toHaveLength(2);
    expect((await call<{ items: unknown[] }>(get, "GET", "/mailapi/attachments?type=image")).body.items).toHaveLength(1);
    expect((await call(get, "GET", "/mailapi/attachments?type=video")).status).toBe(400);
    expect((await call(get, "GET", "/mailapi/attachments?page=0")).status).toBe(400);
  });

  it("finds the largest messages and the senders taking the most room", async () => {
    const get = (await import("@/app/mailapi/storage/largest/route")).GET;
    const res = await call<{ messages: Array<{ folder: string; uid: number; size: number }>; senders: Array<{ address: string; count: number; bytes: number }> }>(get, "GET", "/mailapi/storage/largest");
    expect(res.body.messages.slice(0, 3).map((m) => [m.folder, m.uid, m.size])).toEqual([
      ["Archive", 1, 9000],
      ["INBOX", 2, 5000],
      ["INBOX", 5, 800],
    ]);
    expect(res.body.senders[0]).toEqual({ address: "amara@example.com", name: "Amara", count: 2, bytes: 14000 });
    // Only the person's own folders.
    expect(res.body.messages.some((m) => m.folder.startsWith("Shared/"))).toBe(false);
  });
});

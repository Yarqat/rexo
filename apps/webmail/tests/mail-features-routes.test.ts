import type { ImapFlow } from "imapflow";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageList } from "@/lib/shared/types";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";
import { makeRequest, READ_ONLY_MAILBOX, send, startApiStub, WRITABLE_MAILBOX, type ApiStub, type CallOptions } from "./helpers/routes";

/**
 * Labels, list filters, saved replies and snooze through the real route
 * handlers: a real session in a throwaway Redis, the IMAP stand-in in place
 * of Dovecot, and a stand-in for the API's sharing answer.
 */

const state = vi.hoisted(() => ({ cookie: "", fake: null as unknown as { runner: <R>(fn: (c: ImapFlow) => Promise<R>) => Promise<R> } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "rexo_mail_session" && state.cookie ? { name, value: state.cookie } : undefined),
    set: () => {},
  }),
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

function mailbox(): FakeImap {
  const imap = new FakeImap([
    {
      path: "INBOX",
      messages: [
        msg(1, "2026-12-01T10:00:00Z", { flags: ["\\Seen"], headers: { "List-Id": "<news.example.com>", "List-Unsubscribe": "<https://news.example.com/u/1>" } }),
        msg(2, "2026-12-02T10:00:00Z", {
          headers: { "Content-Type": "multipart/mixed; boundary=x" },
          structure: {
            type: "multipart/mixed",
            childNodes: [
              { part: "1", type: "text/plain", encoding: "7bit", size: 10, parameters: { charset: "utf-8" } },
              { part: "2", type: "application/pdf", encoding: "base64", size: 400, disposition: "attachment", dispositionParameters: { filename: "plan.pdf" } },
            ],
          },
        }),
        msg(3, "2026-12-03T10:00:00Z", {
          flags: ["\\Flagged"],
          headers: { "Content-Type": "multipart/related; boundary=y" },
          structure: {
            type: "multipart/related",
            childNodes: [
              { part: "1", type: "text/html", encoding: "7bit", size: 10, parameters: { charset: "utf-8" } },
              { part: "2", type: "image/png", encoding: "base64", size: 400, id: "<logo@x>", disposition: "inline" },
            ],
          },
        }),
      ],
    },
    { path: "Archive", specialUse: "\\Archive", messages: [] },
    { path: "Trash", specialUse: "\\Trash", messages: [] },
    { path: "Shared/support@example.org/INBOX", readOnly: false, messages: [msg(7, "2026-12-01T10:00:00Z")] },
    { path: "Shared/team@example.org/INBOX", messages: [msg(8, "2026-12-01T10:00:00Z")] },
  ]);
  imap.namespaces = { personal: [{ prefix: "", delimiter: "/" }], other: [{ prefix: "Shared/", delimiter: "/" }], shared: false };
  return imap;
}

async function call<T = Record<string, unknown>>(handler: (r: Request) => Promise<Response>, method: string, path: string, body?: unknown, options?: CallOptions) {
  return send<T>(handler, makeRequest(method, path, body, csrf, options));
}

const routes = {
  labels: () => import("@/app/mailapi/labels/route"),
  label: () => import("@/app/mailapi/labels/[id]/route"),
  action: () => import("@/app/mailapi/messages/action/route"),
  messages: () => import("@/app/mailapi/messages/route"),
  undo: () => import("@/app/mailapi/undo/route"),
  templates: () => import("@/app/mailapi/templates/route"),
  template: () => import("@/app/mailapi/templates/[id]/route"),
  snooze: () => import("@/app/mailapi/snooze/route"),
};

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
  fake = mailbox();
  state.fake = fake;
  api.answer = (path) => (path === "/sharing/mailboxes" ? { status: 200, body: { items: [READ_ONLY_MAILBOX, WRITABLE_MAILBOX] } } : { status: 404, body: {} });
  const { createSession } = await import("@/lib/server/session");
  const session = await createSession(ADDRESS, "hana-password");
  state.cookie = session.id;
  csrf = session.csrf;
});

async function newLabel(name = "Clients", color = "mint") {
  const res = await call<{ id: string; name: string; color: string }>((await routes.labels()).POST, "POST", "/mailapi/labels", { name, color });
  expect(res.status).toBe(201);
  return res.body;
}

describe("labels", () => {
  it("creates, lists, renames and deletes labels with ids of eight letters and digits", async () => {
    const a = await newLabel("Clients", "mint");
    const b = await newLabel("Travel", "sun");
    expect(a.id).toMatch(/^[a-z0-9]{8}$/);
    const list = await call<{ items: unknown[] }>((await routes.labels()).GET, "GET", "/mailapi/labels");
    expect(list.body.items).toEqual([a, b]);

    const renamed = await call((await routes.label()).PATCH, "PATCH", `/mailapi/labels/${a.id}`, { name: "Customers" });
    expect(renamed.body).toEqual({ id: a.id, name: "Customers", color: "mint" });
    const recoloured = await call((await routes.label()).PATCH, "PATCH", `/mailapi/labels/${a.id}`, { color: "slate" });
    expect(recoloured.body).toMatchObject({ name: "Customers", color: "slate" });

    expect((await call((await routes.label()).DELETE, "DELETE", `/mailapi/labels/${b.id}`)).status).toBe(200);
    expect((await call((await routes.label()).DELETE, "DELETE", `/mailapi/labels/${b.id}`)).status).toBe(404);
    expect((await call<{ items: unknown[] }>((await routes.labels()).GET, "GET", "/mailapi/labels")).body.items).toHaveLength(1);
  });

  it("checks names, colours, duplicates and the limit of 20", async () => {
    const post = (await routes.labels()).POST;
    expect((await call(post, "POST", "/mailapi/labels", { name: "", color: "mint" })).status).toBe(400);
    expect((await call(post, "POST", "/mailapi/labels", { name: "x".repeat(41), color: "mint" })).status).toBe(400);
    expect((await call(post, "POST", "/mailapi/labels", { name: "Bad\u0007name", color: "mint" })).status).toBe(400);
    expect((await call(post, "POST", "/mailapi/labels", { name: "Ok", color: "red" })).status).toBe(400);
    expect((await call(post, "POST", "/mailapi/labels", { name: "Ok", color: "mint" })).status).toBe(201);
    expect((await call(post, "POST", "/mailapi/labels", { name: " ok ", color: "sky" })).status).toBe(409);
    for (let i = 1; i < 20; i += 1) expect((await call(post, "POST", "/mailapi/labels", { name: `L${i}`, color: "sky" })).status).toBe(201);
    const over = await call(post, "POST", "/mailapi/labels", { name: "One more", color: "sky" });
    expect(over.status).toBe(409);
    expect(over.body.error?.code).toBe("too_many_labels");
    // Parallel requests cannot pass the limit either.
    await raw.flushall();
    const { createSession } = await import("@/lib/server/session");
    const s = await createSession(ADDRESS, "hana-password");
    state.cookie = s.id;
    csrf = s.csrf;
    const results = await Promise.all(Array.from({ length: 30 }, (_v, i) => call(post, "POST", "/mailapi/labels", { name: `P${i}`, color: "blue" })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(20);
  });

  it("never reports a label as added when the folder refused a 27th keyword", async () => {
    // A Maildir folder already holding 26 keywords, as Dovecot allows.
    const inbox = fake.folder("INBOX");
    inbox.keywordLimit = 26;
    inbox.messages[0]!.flags = ["\\Seen", ...Array.from({ length: 26 }, (_v, i) => `$other${i}`)];
    const label = await newLabel();
    const res = await call(
      (await routes.action()).POST,
      "POST",
      "/mailapi/messages/action",
      { folder: "INBOX", uids: [2], action: "label", labelId: label.id },
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: "label_not_stored",
      message: "This folder can't hold more labels. Remove a label you no longer use from messages in it.",
    });
    expect(inbox.messages[1]!.flags ?? []).not.toContain(`$rexo_${label.id}`);
    // Pinning needs a keyword too, and is refused the same way.
    const pin = await call((await routes.action()).POST, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [2], action: "pin" });
    expect([pin.status, pin.body.error?.code]).toEqual([409, "label_not_stored"]);
    // A keyword the folder already knows still works.
    inbox.messages[0]!.flags!.push(`$rexo_${label.id}`);
    inbox.keywords = undefined;
    inbox.keywordLimit = 27;
    expect((await call((await routes.action()).POST, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [2], action: "label", labelId: label.id })).status).toBe(200);
  });

  it("refuses changes without the CSRF token or from another site, and when signed out", async () => {
    const post = (await routes.labels()).POST;
    expect((await call(post, "POST", "/mailapi/labels", { name: "A", color: "mint" }, { csrf: null })).status).toBe(403);
    expect((await call(post, "POST", "/mailapi/labels", { name: "A", color: "mint" }, { csrf: "wrong" })).status).toBe(403);
    expect((await call(post, "POST", "/mailapi/labels", { name: "A", color: "mint" }, { origin: "https://evil.example" })).status).toBe(403);
    state.cookie = "";
    expect((await call((await routes.labels()).GET, "GET", "/mailapi/labels")).status).toBe(401);
  });

  it("labels and unlabels messages as IMAP keywords, and undoes it exactly", async () => {
    const label = await newLabel();
    const action = (await routes.action()).POST;
    fake.folder("INBOX").messages[0]!.flags!.push(`$rexo_${label.id}`);
    const res = await call<{ affected: number; undoId: string }>(action, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [1, 2], action: "label", labelId: label.id });
    expect(res.status).toBe(200);
    expect(fake.folder("INBOX").messages.map((m) => m.flags?.includes(`$rexo_${label.id}`) ?? false)).toEqual([true, true, false]);

    const list = await call<MessageList>((await routes.messages()).GET, "GET", "/mailapi/messages?folder=INBOX");
    expect(list.body.items.find((m) => m.uid === 2)?.labels).toEqual([label.id]);

    // Undo takes it off message 2 only, which did not have it before.
    expect((await call((await routes.undo()).POST, "POST", "/mailapi/undo", { ids: [res.body.undoId] })).status).toBe(200);
    expect(fake.folder("INBOX").messages.map((m) => m.flags?.includes(`$rexo_${label.id}`) ?? false)).toEqual([true, false, false]);

    const off = await call(action, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [1], action: "unlabel", labelId: label.id });
    expect(off.status).toBe(200);
    expect(fake.folder("INBOX").messages[0]!.flags).not.toContain(`$rexo_${label.id}`);
  });

  it("refuses unknown labels and labelling in a mailbox the person can only read", async () => {
    const label = await newLabel();
    const action = (await routes.action()).POST;
    expect((await call(action, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [1], action: "label", labelId: "zzzzzzzz" })).status).toBe(404);
    expect((await call(action, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [1], action: "label", labelId: "../x" })).status).toBe(400);
    expect((await call(action, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [1], action: "label" })).status).toBe(400);

    const ro = await call(action, "POST", "/mailapi/messages/action", { folder: "Shared/support@example.org/INBOX", uids: [7], action: "label", labelId: label.id });
    expect(ro.status).toBe(403);
    expect(ro.body.error?.code).toBe("read_only");
    expect(fake.folder("Shared/support@example.org/INBOX").messages[0]!.flags ?? []).toEqual([]);

    const rw = await call(action, "POST", "/mailapi/messages/action", { folder: "Shared/team@example.org/INBOX", uids: [8], action: "label", labelId: label.id });
    expect(rw.status).toBe(200);

    // A folder the mail server itself opens read-only is refused too.
    fake.folder("Shared/team@example.org/INBOX").readOnly = true;
    expect((await call(action, "POST", "/mailapi/messages/action", { folder: "Shared/team@example.org/INBOX", uids: [8], action: "unlabel", labelId: label.id })).status).toBe(403);

    // When the API cannot say, another mailbox's folder is refused rather than guessed.
    api.answer = () => ({ status: 500, body: {} });
    expect((await call(action, "POST", "/mailapi/messages/action", { folder: "Shared/team@example.org/INBOX", uids: [8], action: "label", labelId: label.id })).status).toBe(503);
  });

  it("only lists labels that still exist, and clears a deleted label's keyword from the person's folders", async () => {
    const label = await newLabel();
    await call((await routes.action()).POST, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [1, 3], action: "label", labelId: label.id });
    fake.folder("INBOX").messages[1]!.flags = ["$rexo_aaaaaaaa"];
    const before = await call<MessageList>((await routes.messages()).GET, "GET", "/mailapi/messages?folder=INBOX");
    expect(before.body.items.map((m) => m.labels)).toEqual([[label.id], [], [label.id]]);
    const del = await call<{ cleared: number }>((await routes.label()).DELETE, "DELETE", `/mailapi/labels/${label.id}`);
    expect(del.body.cleared).toBe(2);
    expect(fake.folder("INBOX").messages.flatMap((m) => m.flags ?? []).filter((f) => f.startsWith("$rexo_"))).toEqual(["$rexo_aaaaaaaa"]);
  });
});

describe("list filters", () => {
  const list = async (query: string) => (await call<MessageList>((await routes.messages()).GET, "GET", `/mailapi/messages?folder=INBOX&${query}`)).body;

  it("marks newsletters and real attachments on every message", async () => {
    const all = await list("");
    expect(all.items.map((m) => [m.uid, m.isNewsletter, m.hasAttachments])).toEqual([
      [3, false, false],
      [2, false, true],
      [1, true, false],
    ]);
  });

  it("filters unread, flagged, newsletters, attachments and a label, with search and paging", async () => {
    expect((await list("filter=unread")).items.map((m) => m.uid)).toEqual([3, 2]);
    expect((await list("filter=flagged")).items.map((m) => m.uid)).toEqual([3]);
    expect((await list("filter=newsletters")).items.map((m) => m.uid)).toEqual([1]);
    // The picture in message 3 is part of its body, not an attachment.
    const files = await list("filter=attachments");
    expect(files.items.map((m) => m.uid)).toEqual([2]);
    expect(files.total).toBe(1);
    const label = await newLabel();
    await call((await routes.action()).POST, "POST", "/mailapi/messages/action", { folder: "INBOX", uids: [1, 3], action: "label", labelId: label.id });
    expect((await list(`filter=labels:${label.id}`)).items.map((m) => m.uid)).toEqual([3, 1]);
    const paged = await list(`filter=labels:${label.id}&page=2&pageSize=1`);
    expect([paged.items.map((m) => m.uid), paged.total]).toEqual([[1], 2]);
    expect((await list(`filter=unread&q=${encodeURIComponent("Message 3")}`)).items.map((m) => m.uid)).toEqual([3]);
  });

  it("refuses unknown filters", async () => {
    for (const f of ["spam", "labels:", "labels:ABCDEFGH", "labels:abc", "unread)"]) {
      const res = await call((await routes.messages()).GET, "GET", `/mailapi/messages?folder=INBOX&filter=${encodeURIComponent(f)}`);
      expect(res.status, f).toBe(400);
    }
  });
});

describe("saved replies", () => {
  it("creates, lists, edits and deletes, sanitising the HTML", async () => {
    const post = (await routes.templates()).POST;
    const created = await call<{ id: string; html: string; subject?: string; updatedAt: string }>(post, "POST", "/mailapi/templates", {
      name: "Thanks",
      subject: "Re: your order",
      html: '<p onclick="x()">Thanks!<script>alert(1)</script><img src="https://tracker.example/p.gif"><a href="javascript:alert(1)">x</a></p>',
    });
    expect(created.status).toBe(201);
    expect(created.body.html).toBe("<p>Thanks!<a>x</a></p>");
    expect(created.body.subject).toBe("Re: your order");
    expect(new Date(created.body.updatedAt).getTime()).toBeGreaterThan(0);

    const patch = await call<{ name: string; subject?: string }>((await routes.template()).PATCH, "PATCH", `/mailapi/templates/${created.body.id}`, { name: "Thank you", subject: "" });
    expect(patch.body).toMatchObject({ name: "Thank you", html: "<p>Thanks!<a>x</a></p>" });
    expect(patch.body.subject).toBeUndefined();
    const items = (await call<{ items: Array<{ id: string }> }>((await routes.templates()).GET, "GET", "/mailapi/templates")).body.items;
    expect(items.map((t) => t.id)).toEqual([created.body.id]);
    expect((await call((await routes.template()).DELETE, "DELETE", `/mailapi/templates/${created.body.id}`)).status).toBe(200);
    expect((await call((await routes.template()).DELETE, "DELETE", `/mailapi/templates/${created.body.id}`)).status).toBe(404);
  });

  it("enforces the name, size and count limits, and CSRF", async () => {
    const post = (await routes.templates()).POST;
    expect((await call(post, "POST", "/mailapi/templates", { name: "x".repeat(61), html: "<p>a</p>" })).status).toBe(400);
    expect((await call(post, "POST", "/mailapi/templates", { name: "Big", html: "a".repeat(20 * 1024 + 1) })).status).toBe(413);
    expect((await call(post, "POST", "/mailapi/templates", { name: "No html" })).status).toBe(400);
    expect((await call(post, "POST", "/mailapi/templates", { name: "A", html: "<p>a</p>" }, { csrf: null })).status).toBe(403);
    expect((await call((await routes.template()).PATCH, "PATCH", "/mailapi/templates/nope", { name: "A" })).status).toBe(404);
    const results = await Promise.all(Array.from({ length: 105 }, (_v, i) => call(post, "POST", "/mailapi/templates", { name: `T${i}`, html: "<p>a</p>" })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(100);
    expect(results.find((r) => r.status !== 201)?.body.error?.code).toBe("too_many_templates");
  });
});

describe("snooze routes", () => {
  const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

  it("snoozes into a new Snoozed folder, lists it, shows the time in the list, and undoes", async () => {
    const until = inAnHour();
    const res = await call<{ items: Array<{ uid: number; until: string }>; undoId: string }>((await routes.snooze()).POST, "POST", "/mailapi/snooze", { folder: "INBOX", uids: [2, 3], until });
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      { uid: 1, until },
      { uid: 2, until },
    ]);
    expect(fake.folders.has("Snoozed")).toBe(true);
    expect(fake.folder("INBOX").messages.map((m) => m.uid)).toEqual([1]);

    const listed = await call<{ items: Array<{ uid: number; subject: string; from: unknown; until: string }> }>((await routes.snooze()).GET, "GET", "/mailapi/snooze");
    expect(listed.body.items.map((i) => [i.uid, i.subject, i.until])).toEqual([
      [1, "Message 2", until],
      [2, "Message 3", until],
    ]);
    const inFolder = await call<MessageList>((await routes.messages()).GET, "GET", "/mailapi/messages?folder=Snoozed");
    expect(inFolder.body.items.map((m) => m.snoozedUntil)).toEqual([until, until]);

    expect((await call((await routes.undo()).POST, "POST", "/mailapi/undo", { ids: [res.body.undoId] })).status).toBe(200);
    expect(fake.folder("INBOX").messages.map((m) => m.subject).sort()).toEqual(["Message 1", "Message 2", "Message 3"]);
    expect((await call<{ items: unknown[] }>((await routes.snooze()).GET, "GET", "/mailapi/snooze")).body.items).toEqual([]);
  });

  it("brings messages back by hand, and snoozes again with a new time", async () => {
    const snooze = (await routes.snooze()).POST;
    await call(snooze, "POST", "/mailapi/snooze", { folder: "INBOX", uids: [1, 2], until: inAnHour() });
    const later = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    const again = await call<{ items: Array<{ uid: number; until: string }> }>(snooze, "POST", "/mailapi/snooze", { folder: "Snoozed", uids: [1], until: later });
    expect(again.body.items).toEqual([{ uid: 1, until: later }]);
    const listed = await call<{ items: Array<{ uid: number; until: string }> }>((await routes.snooze()).GET, "GET", "/mailapi/snooze");
    expect(listed.body.items.find((i) => i.uid === 1)?.until).toBe(later);

    const back = await call<{ affected: number }>((await routes.snooze()).DELETE, "DELETE", "/mailapi/snooze", { uids: [1, 2] });
    expect(back.body.affected).toBe(2);
    expect(fake.folder("Snoozed").messages).toEqual([]);
    expect(fake.folder("INBOX").messages).toHaveLength(3);
    expect((await call<{ items: unknown[] }>((await routes.snooze()).GET, "GET", "/mailapi/snooze")).body.items).toEqual([]);
  });

  it("checks the time, the selection, CSRF and shared-mailbox rights", async () => {
    const snooze = (await routes.snooze()).POST;
    const soon = new Date(Date.now() + 10_000).toISOString();
    const tooFar = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString();
    expect((await call(snooze, "POST", "/mailapi/snooze", { folder: "INBOX", uids: [1], until: soon })).status).toBe(400);
    expect((await call(snooze, "POST", "/mailapi/snooze", { folder: "INBOX", uids: [1], until: tooFar })).status).toBe(400);
    expect((await call(snooze, "POST", "/mailapi/snooze", { folder: "INBOX", uids: [1], until: "tomorrow" })).status).toBe(400);
    expect((await call(snooze, "POST", "/mailapi/snooze", { folder: "INBOX", uids: [], until: inAnHour() })).status).toBe(400);
    expect((await call(snooze, "POST", "/mailapi/snooze", { folder: "INBOX", uids: [1.5], until: inAnHour() })).status).toBe(400);
    expect((await call(snooze, "POST", "/mailapi/snooze", { folder: "INBOX", uids: [1], until: inAnHour() }, { csrf: null })).status).toBe(403);
    const ro = await call(snooze, "POST", "/mailapi/snooze", { folder: "Shared/support@example.org/INBOX", uids: [7], until: inAnHour() });
    expect([ro.status, ro.body.error?.code]).toEqual([403, "read_only"]);
    const rw = await call(snooze, "POST", "/mailapi/snooze", { folder: "Shared/team@example.org/INBOX", uids: [8], until: inAnHour() });
    expect([rw.status, rw.body.error?.code]).toEqual([400, "snooze_own_mailbox"]);
    expect(fake.folder("Shared/support@example.org/INBOX").messages).toHaveLength(1);
    expect(fake.folders.has("Snoozed")).toBe(false);
  });
});

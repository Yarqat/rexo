import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ImapFlow } from "imapflow";
import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuiltMessage } from "@/lib/server/compose";
import type { OutboxItem, RestoredCompose } from "@/lib/shared/types";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";
import { makeRequest, send } from "./helpers/routes";

const state = vi.hoisted(() => ({
  cookie: "",
  fake: null as unknown as { runner: <R>(fn: (c: ImapFlow) => Promise<R>) => Promise<R> },
  sent: [] as Array<{ address?: string; password: string; recipients: string[]; from?: string }>,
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
    sendMessage: async (session: { address: string; password: string }, built: BuiltMessage) => {
      state.sent.push({ address: session.address, password: session.password, recipients: built.recipients, from: built.from });
    },
  };
});

const ADDRESS = "hana@example.org";
const DAY = 24 * 60 * 60 * 1000;
let redis: TestRedis;
let raw: Redis;
let csrf = "";
let fake: FakeImap;
let uploads: string;

const routes = {
  send: () => import("@/app/mailapi/send/route"),
  outbox: () => import("@/app/mailapi/outbox/route"),
  outboxItem: () => import("@/app/mailapi/outbox/[id]/route"),
};
const payload = (extra: Record<string, unknown> = {}) => ({ to: "Lukas <lukas@example.com>", cc: "", bcc: "", subject: "Monday", format: "text", html: "", text: "See you.", uploads: [], ...extra });

beforeAll(async () => {
  redis = await startRedis();
  process.env.REDIS_URL = redis.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  uploads = await fs.mkdtemp(path.join(os.tmpdir(), "rexo-webmail-uploads-"));
  process.env.WEBMAIL_UPLOAD_DIR = uploads;
  raw = new Redis(redis.url);
});

afterAll(async () => {
  const { closeRedis } = await import("@/lib/server/redis");
  await closeRedis();
  await raw.quit();
  await redis.stop();
  await fs.rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
  await raw.flushall();
  state.sent = [];
  fake = new FakeImap([
    { path: "INBOX", messages: [] },
    { path: "Drafts", specialUse: "\\Drafts", messages: [msg(12, "2026-12-01T10:00:00Z")] },
    { path: "Sent", specialUse: "\\Sent", messages: [] },
  ]);
  state.fake = fake;
  const { createSession } = await import("@/lib/server/session");
  const session = await createSession(ADDRESS, "hana-password");
  state.cookie = session.id;
  csrf = session.csrf;
});

async function schedule(sendAt: number, extra: Record<string, unknown> = {}) {
  return send<{ ok: boolean; scheduled: OutboxItem }>((await routes.send()).POST, makeRequest("POST", "/mailapi/send", payload({ sendAt: new Date(sendAt).toISOString(), ...extra }), csrf));
}

describe("send later", () => {
  it("holds the message in the outbox until its time, removes the draft, and lists it", async () => {
    const at = Date.now() + 3 * DAY;
    const res = await schedule(at, { draft: { folder: "Drafts", uid: 12 } });
    expect(res.status).toBe(201);
    expect(res.body.scheduled).toMatchObject({ state: "scheduled", sendAt: at, subject: "Monday", to: "Lukas <lukas@example.com>" });
    expect(state.sent).toEqual([]);
    expect(fake.folder("Drafts").messages).toEqual([]);
    const list = await send<{ items: OutboxItem[] }>((await routes.outbox()).GET, makeRequest("GET", "/mailapi/outbox", undefined, csrf));
    expect(list.body.items.map((i) => i.id)).toEqual([res.body.scheduled.id]);
    // The list of the mailbox's held messages lives as long as the message waits, not a day.
    expect(await raw.ttl("rexo:webmail:outbox:mine:hana@example.org")).toBeGreaterThan(3 * 24 * 60 * 60);
    const { loadJob } = await import("@/lib/server/outbox/store");
    expect((await loadJob(res.body.scheduled.id))?.payload.draft).toBeUndefined();
  });

  it("is sent once by the outbox worker when due, with the newest password webmail has seen", async () => {
    const at = Date.now() + 2 * DAY;
    const res = await schedule(at);
    const { runDue } = await import("@/lib/server/outbox/worker");
    const { mailDelivery } = await import("@/lib/server/outbox/deliver");
    expect(await runDue(mailDelivery, at - 1)).toBe(0);
    // Meanwhile the password was changed and the person used webmail with the new one.
    const { refreshCredential } = await import("@/lib/server/background-credential");
    await refreshCredential({ address: ADDRESS, password: "new-password" });
    const counts = await Promise.all([runDue(mailDelivery, at), runDue(mailDelivery, at)]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    expect(state.sent).toMatchObject([{ address: ADDRESS, password: "new-password", recipients: ["lukas@example.com"] }]);
    expect(fake.folder("Sent").messages).toHaveLength(1);
    const { listOutbox } = await import("@/lib/server/outbox/store");
    expect((await listOutbox(ADDRESS)).find((i) => i.id === res.body.scheduled.id)?.state).toBe("sent");
  });

  it("sends each mailbox's message as that mailbox, with its own password, when two are due at once", async () => {
    const { scheduleAt } = await import("@/lib/server/outbox/store");
    const { rememberCredential } = await import("@/lib/server/background-credential");
    const at = Date.now() + DAY;
    const amara = { address: "amara@example.org", password: "amara-password" };
    const hana = { address: ADDRESS, password: "hana-password" };
    for (const who of [hana, amara]) {
      await rememberCredential(who, at);
      await scheduleAt(who, payload({ subject: `From ${who.address}` }) as never, at);
    }
    const { runDue } = await import("@/lib/server/outbox/worker");
    const { mailDelivery } = await import("@/lib/server/outbox/deliver");
    await Promise.all([runDue(mailDelivery, at), runDue(mailDelivery, at)]);
    expect(state.sent.map((s) => [s.address, s.password, s.from]).sort()).toEqual([
      ["amara@example.org", "amara-password", "amara@example.org"],
      ["hana@example.org", "hana-password", "hana@example.org"],
    ]);
  });

  it("watches a message sent with a reminder for a reply", async () => {
    const res = await send<{ ok: boolean }>((await routes.send()).POST, makeRequest("POST", "/mailapi/send", payload({ remindIfNoReplyDays: 3 }), csrf));
    expect(res.status).toBe(200);
    const { listFollowUps } = await import("@/lib/server/followups");
    const items = await listFollowUps(ADDRESS);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ subject: "Monday", to: ["lukas@example.com"], status: "waiting" });
    expect(items[0]!.dueAt - items[0]!.sentAt).toBe(3 * DAY);
    expect((await send((await routes.send()).POST, makeRequest("POST", "/mailapi/send", payload({ remindIfNoReplyDays: 4 }), csrf))).status).toBe(400);

    // Sent later with a reminder: the watch starts when it actually goes.
    const at = Date.now() + DAY;
    await schedule(at, { remindIfNoReplyDays: 2, subject: "Later" });
    const { runDue } = await import("@/lib/server/outbox/worker");
    const { mailDelivery } = await import("@/lib/server/outbox/deliver");
    await runDue(mailDelivery, at);
    expect((await listFollowUps(ADDRESS)).map((f) => f.subject).sort()).toEqual(["Later", "Monday"]);
  });

  it("can be cancelled with DELETE /mailapi/outbox/:id, handing back the draft state", async () => {
    const res = await schedule(Date.now() + DAY);
    const cancel = await send<{ restored: RestoredCompose }>((await routes.outboxItem()).DELETE, makeRequest("DELETE", `/mailapi/outbox/${res.body.scheduled.id}`, undefined, csrf));
    expect(cancel.status).toBe(200);
    expect(cancel.body.restored.payload).toMatchObject({ to: "Lukas <lukas@example.com>", subject: "Monday", text: "See you." });
    expect((await send((await routes.outboxItem()).DELETE, makeRequest("DELETE", `/mailapi/outbox/${res.body.scheduled.id}`, undefined, csrf))).status).toBe(404);
    expect((await send((await routes.outboxItem()).DELETE, makeRequest("DELETE", "/mailapi/outbox/not-an-id", undefined, csrf))).status).toBe(404);
    const other = await schedule(Date.now() + DAY);
    expect((await send((await routes.outboxItem()).DELETE, makeRequest("DELETE", `/mailapi/outbox/${other.body.scheduled.id}`, undefined, csrf, { csrf: null }))).status).toBe(403);
    const { runDue } = await import("@/lib/server/outbox/worker");
    const { mailDelivery } = await import("@/lib/server/outbox/deliver");
    await runDue(mailDelivery, Date.now() + 2 * DAY);
    expect(state.sent).toHaveLength(1);
  });

  it("hands the Track ticks back with the draft on undo send and on cancelling a scheduled message", async () => {
    const tracked = { format: "html", html: "<p>See <a href=\"https://example.net/plan\">the plan</a>.</p>", trackOpens: true, trackClicks: true };
    const held = await send<OutboxItem>((await routes.outbox()).POST, makeRequest("POST", "/mailapi/outbox", payload(tracked), csrf));
    expect(held.status).toBe(201);
    const undone = await send<{ restored: RestoredCompose }>((await routes.outbox()).DELETE, makeRequest("DELETE", "/mailapi/outbox", { id: held.body.id }, csrf));
    expect(undone.status).toBe(200);
    expect(undone.body.restored.payload).toMatchObject({ subject: "Monday", trackOpens: true, trackClicks: true });

    const opensOnly = await schedule(Date.now() + DAY, { ...tracked, trackClicks: false });
    const cancel = await send<{ restored: RestoredCompose }>((await routes.outboxItem()).DELETE, makeRequest("DELETE", `/mailapi/outbox/${opensOnly.body.scheduled.id}`, undefined, csrf));
    expect(cancel.body.restored.payload).toMatchObject({ trackOpens: true, trackClicks: false });
    expect(state.sent).toEqual([]);
  });

  it("checks the time, the recipients and CSRF before holding anything", async () => {
    expect((await schedule(Date.now() + 10_000)).status).toBe(400);
    expect((await schedule(Date.now() + 400 * DAY)).status).toBe(400);
    expect((await send((await routes.send()).POST, makeRequest("POST", "/mailapi/send", payload({ sendAt: "next week" }), csrf))).status).toBe(400);
    expect((await schedule(Date.now() + DAY, { to: "not an address" })).status).toBe(400);
    expect((await send((await routes.send()).POST, makeRequest("POST", "/mailapi/send", payload({ sendAt: new Date(Date.now() + DAY).toISOString() }), csrf, { csrf: null }))).status).toBe(403);
    const { listOutbox } = await import("@/lib/server/outbox/store");
    expect(await listOutbox(ADDRESS)).toEqual([]);
  });

  it("allows at most 100 waiting messages per mailbox, even in parallel, and frees a place when one is cancelled", async () => {
    const { scheduleAt, cancelSend, forgetJob } = await import("@/lib/server/outbox/store");
    const session = { address: ADDRESS, password: "p" };
    const at = Date.now() + DAY;
    const results = await Promise.allSettled(Array.from({ length: 105 }, () => scheduleAt(session, payload() as never, at)));
    const ok = results.filter((r): r is PromiseFulfilledResult<OutboxItem> => r.status === "fulfilled");
    expect(ok).toHaveLength(100);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(5);
    const res = await schedule(at);
    expect([res.status, res.body.error?.code]).toEqual([409, "too_many_scheduled"]);
    await cancelSend(ADDRESS, ok[0]!.value.id);
    await forgetJob(ADDRESS, ok[0]!.value.id);
    expect((await schedule(at)).status).toBe(201);
  });

  it("keeps the attachments the message needs past the usual day", async () => {
    const { saveUploadBuffer, getUpload } = await import("@/lib/server/uploads");
    const file = await saveUploadBuffer(ADDRESS, "plan.pdf", "application/pdf", Buffer.from("%PDF"));
    const at = Date.now() + 5 * DAY;
    expect((await schedule(at, { uploads: [file.id] })).status).toBe(201);
    const meta = JSON.parse(await fs.readFile(path.join(uploads, `${file.id}.json`), "utf8")) as { keepUntil: number };
    expect(meta.keepUntil).toBe(at + DAY);
    // Two days on, a normal upload would be gone; this one is still there.
    vi.useFakeTimers({ now: Date.now() + 2 * DAY, toFake: ["Date"] });
    try {
      expect(await getUpload(ADDRESS, file.id)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

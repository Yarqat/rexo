import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rememberCredential } from "@/lib/server/background-credential";
import {
  claimDueFollowUps,
  CHECK_EVERY_MS,
  createFollowUp,
  deleteFollowUp,
  KEEP_REPLIED_MS,
  listFollowUps,
  MAX_FOLLOW_UPS,
  runDueFollowUps,
  sweepStaleFollowUps,
  type Connect,
} from "@/lib/server/followups";
import { closeRedis } from "@/lib/server/redis";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

const DAY = 24 * 60 * 60 * 1000;
let server: TestRedis;
let raw: Redis;

beforeAll(async () => {
  server = await startRedis();
  process.env.REDIS_URL = server.url;
  process.env.REXO_SECRET_KEY = TEST_SECRET;
  raw = new Redis(server.url);
});

afterAll(async () => {
  await closeRedis();
  await raw.quit();
  await server.stop();
});

beforeEach(async () => {
  await raw.flushall();
});

/** One stand-in mailbox per address; records which address and password each connection used. */
function connectTo(boxes: Record<string, FakeImap>, used: Array<[string, string]> = []): Connect {
  return (credential) => async (fn) => {
    used.push([credential.address, credential.password]);
    const box = boxes[credential.address];
    if (!box) throw new Error("no such mailbox");
    return box.runner(fn);
  };
}

function mailbox(replies: Array<{ uid: number; from: string; inReplyTo: string }> = []) {
  return new FakeImap([
    {
      path: "INBOX",
      messages: replies.map((r) => msg(r.uid, "2026-12-05T10:00:00Z", { from: [{ address: r.from }], headers: { "In-Reply-To": r.inReplyTo } })),
    },
    { path: "Archive", specialUse: "\\Archive", messages: [] },
    { path: "Sent", specialUse: "\\Sent", messages: [] },
  ]);
}

async function track(address: string, messageId: string, t: number, days = 3) {
  await rememberCredential({ address, password: `${address}-password` }, t + days * DAY, t);
  return createFollowUp(address, { messageId, subject: `About ${messageId}`, to: ["lukas@example.com"], sentAt: t, dueAt: t + days * DAY }, t);
}

describe("follow-up reminders", () => {
  it("marks an item replied when someone else answers, and due when nobody does", async () => {
    const t = Date.now();
    const box = mailbox([
      { uid: 1, from: "lukas@example.com", inReplyTo: "<a@example.org>" },
      // A note to yourself in the thread is not a reply.
      { uid: 2, from: "hana@example.org", inReplyTo: "<b@example.org>" },
    ]);
    await track("hana@example.org", "a@example.org", t);
    await track("hana@example.org", "b@example.org", t);
    expect((await listFollowUps("hana@example.org", t)).map((f) => f.status)).toEqual(["waiting", "waiting"]);

    // The first look is six hours in.
    expect(await runDueFollowUps(connectTo({ "hana@example.org": box }), t + 1000)).toBe(0);
    await runDueFollowUps(connectTo({ "hana@example.org": box }), t + CHECK_EVERY_MS);
    const after = await listFollowUps("hana@example.org", t + CHECK_EVERY_MS);
    // Equal due times are ordered by the random id; sort by Message-ID to compare.
    expect(after.map((f) => [f.messageId, f.status]).sort()).toEqual([
      ["a@example.org", "replied"],
      ["b@example.org", "waiting"],
    ]);

    // Three days on, still no reply to b: it is due.
    for (let at = t + 2 * CHECK_EVERY_MS; at <= t + 3 * DAY; at += CHECK_EVERY_MS) await runDueFollowUps(connectTo({ "hana@example.org": box }), at);
    const due = await listFollowUps("hana@example.org", t + 3 * DAY);
    expect(due.find((f) => f.messageId === "b@example.org")?.status).toBe("due");

    // Replied items are dropped after a week.
    await runDueFollowUps(connectTo({ "hana@example.org": box }), t + CHECK_EVERY_MS + KEEP_REPLIED_MS);
    expect((await listFollowUps("hana@example.org", t + CHECK_EVERY_MS + KEEP_REPLIED_MS)).map((f) => f.messageId)).toEqual(["b@example.org"]);
  });

  it("finds replies filed in Archive too", async () => {
    const t = Date.now();
    const box = mailbox();
    box.folder("Archive").messages.push(msg(5, "2026-12-05T10:00:00Z", { from: [{ address: "x@example.com" }], headers: { References: "<z@x> <c@example.org>" } }));
    await track("hana@example.org", "c@example.org", t);
    await runDueFollowUps(connectTo({ "hana@example.org": box }), t + CHECK_EVERY_MS);
    expect((await listFollowUps("hana@example.org", t + CHECK_EVERY_MS))[0]!.status).toBe("replied");
  });

  it("acts for each item's own mailbox with that mailbox's own password, when two are due at once", async () => {
    const t = Date.now();
    const hanaBox = mailbox([{ uid: 1, from: "lukas@example.com", inReplyTo: "<shared-id@x>" }]);
    const amaraBox = mailbox();
    await track("hana@example.org", "shared-id@x", t);
    await track("amara@example.org", "shared-id@x", t);
    const used: Array<[string, string]> = [];
    await Promise.all([runDueFollowUps(connectTo({ "hana@example.org": hanaBox, "amara@example.org": amaraBox }, used), t + CHECK_EVERY_MS), runDueFollowUps(connectTo({ "hana@example.org": hanaBox, "amara@example.org": amaraBox }, used), t + CHECK_EVERY_MS)]);
    expect(used.sort()).toEqual([
      ["amara@example.org", "amara@example.org-password"],
      ["hana@example.org", "hana@example.org-password"],
    ]);
    // Hana got a reply in her mailbox; Amara did not in hers, though the Message-ID is the same.
    expect((await listFollowUps("hana@example.org", t + CHECK_EVERY_MS))[0]!.status).toBe("replied");
    expect((await listFollowUps("amara@example.org", t + CHECK_EVERY_MS))[0]!.status).toBe("waiting");
  });

  it("keeps one item per sent message, at most 200 per mailbox, and deletes on request", async () => {
    const t = Date.now();
    const first = await track("hana@example.org", "same@x", t, 3);
    const second = await track("hana@example.org", "same@x", t, 7);
    const items = await listFollowUps("hana@example.org", t);
    expect(items.map((f) => f.id)).toEqual([second.id]);
    expect(first.id).not.toBe(second.id);
    // The replaced item's check is gone too.
    expect((await claimDueFollowUps(t + 30 * DAY)).filter((m) => m.startsWith(first.id))).toEqual([]);

    await raw.flushall();
    const results = await Promise.allSettled(Array.from({ length: MAX_FOLLOW_UPS + 5 }, (_v, i) => track("hana@example.org", `m${i}@x`, t)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(MAX_FOLLOW_UPS);
    const any = (await listFollowUps("hana@example.org", t))[0]!;
    expect(await deleteFollowUp("hana@example.org", any.id)).toBe(true);
    expect(await deleteFollowUp("hana@example.org", any.id)).toBe(false);
    expect(await deleteFollowUp("amara@example.org", (await listFollowUps("hana@example.org", t))[0]!.id)).toBe(false);
  });

  it("claims each check once across workers, retries later when the mail server is away, and requeues a vanished claim", async () => {
    const t = Date.now();
    await track("hana@example.org", "a@x", t);
    const claims = await Promise.all(Array.from({ length: 6 }, () => claimDueFollowUps(t + CHECK_EVERY_MS)));
    expect(claims.flat()).toHaveLength(1);
    expect(await sweepStaleFollowUps(t + CHECK_EVERY_MS + 11 * 60_000)).toBe(1);

    const failing: Connect = () => async () => {
      throw Object.assign(new Error("down"), { code: "ECONNREFUSED" });
    };
    await runDueFollowUps(failing, t + CHECK_EVERY_MS + 11 * 60_000);
    expect((await listFollowUps("hana@example.org", t))[0]!.attempts).toBe(1);
    expect(await claimDueFollowUps(t + CHECK_EVERY_MS + 12 * 60_000)).toEqual([]);
  });
});

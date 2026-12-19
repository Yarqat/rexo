import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCredential, refreshCredential, rememberCredential } from "@/lib/server/background-credential";
import { closeRedis } from "@/lib/server/redis";
import { snoozeMessages } from "@/lib/server/snooze/mail";
import { claimDueSnoozes, listSnoozed, saveSnoozed, sweepStaleSnoozes, takeSnoozed } from "@/lib/server/snooze/store";
import { GIVE_UP_MS, runDueSnoozes, startSnoozeWorker, type Connect } from "@/lib/server/snooze/worker";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

const hana = { address: "hana@example.org", password: "hana-password" };
const HOUR = 60 * 60 * 1000;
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

function mailbox() {
  return new FakeImap([
    { path: "INBOX", messages: [msg(1, "2026-12-01T10:00:00Z", { flags: ["\\Seen", "$rexo_abcdefgh"] }), msg(2, "2026-12-02T10:00:00Z", { flags: ["\\Seen", "$RexoSnoozed"] })] },
    { path: "Archive", specialUse: "\\Archive", messages: [] },
  ]);
}

/** Every connection goes to the same stand-in, and records which password was used. */
function connectTo(imap: FakeImap, used: string[] = [], fail?: Error): Connect {
  return (credential) => async (fn) => {
    used.push(credential.password);
    if (fail) throw fail;
    return imap.runner(fn);
  };
}

async function snooze(imap: FakeImap, uids: number[], until: number) {
  const outcome = await snoozeMessages(imap.client, "INBOX", uids, until);
  await rememberCredential(hana, until);
  await saveSnoozed(hana.address, outcome.records);
  return outcome;
}

describe("snoozing on the mail server", () => {
  it("moves messages to Snoozed with their labels, and records Message-ID and the new UID", async () => {
    const imap = mailbox();
    const until = Date.now() + HOUR;
    const outcome = await snooze(imap, [1, 2], until);
    expect(imap.folder("Snoozed").messages.map((m) => [m.uid, m.flags])).toEqual([
      [1, ["\\Seen", "$rexo_abcdefgh"]],
      // Snoozed again after coming back: the "back" mark goes until it is back once more.
      [2, ["\\Seen"]],
    ]);
    expect(outcome.undo).toEqual({ kind: "unsnooze", folder: "Snoozed", uids: [1, 2], target: "INBOX" });
    expect((await listSnoozed(hana.address)).map((r) => [r.uid, r.messageId, r.origin, r.until, r.subject])).toEqual([
      [1, "m1@fake.example", "INBOX", until, "Message 1"],
      [2, "m2@fake.example", "INBOX", until, "Message 2"],
    ]);
  });
});

describe("the snooze worker", () => {
  it("brings a due message back to the Inbox exactly once, unread and marked, across two workers", async () => {
    const imap = mailbox();
    const t = Date.now();
    await snooze(imap, [1], t + HOUR);
    const workerA = connectTo(imap);
    const workerB = connectTo(imap);
    expect(await runDueSnoozes(workerA, t + HOUR - 1)).toBe(0);
    const counts = await Promise.all([runDueSnoozes(workerA, t + HOUR), runDueSnoozes(workerB, t + HOUR), runDueSnoozes(workerA, t + HOUR)]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    expect(imap.folder("Snoozed").messages).toEqual([]);
    const back = imap.folder("INBOX").messages.filter((m) => m.subject === "Message 1");
    expect(back).toHaveLength(1);
    expect(back[0]!.flags).toEqual(["$rexo_abcdefgh", "$RexoSnoozed"]);
    expect(imap.log.filter((l) => l.startsWith("MOVE")).filter((l) => l.endsWith("INBOX"))).toHaveLength(1);
    expect(await listSnoozed(hana.address)).toEqual([]);
    // Later runs find nothing more to do.
    expect(await runDueSnoozes(workerB, t + 2 * HOUR)).toBe(0);
  });

  it("acts for each record's own mailbox with that mailbox's own password, when two are due at once", async () => {
    const t = Date.now();
    const amara = { address: "amara@example.org", password: "amara-password" };
    const boxes: Record<string, FakeImap> = { [hana.address]: mailbox(), [amara.address]: mailbox() };
    for (const [who, uid] of [
      [hana, 1],
      [amara, 2],
    ] as const) {
      const outcome = await snoozeMessages(boxes[who.address]!.client, "INBOX", [uid], t + HOUR);
      await rememberCredential(who, t + HOUR, t);
      await saveSnoozed(who.address, outcome.records);
    }
    const used: Array<[string, string]> = [];
    const connect: Connect = (credential) => async (fn) => {
      used.push([credential.address, credential.password]);
      return boxes[credential.address]!.runner(fn);
    };
    await Promise.all([runDueSnoozes(connect, t + HOUR), runDueSnoozes(connect, t + HOUR)]);
    expect(used.sort()).toEqual([
      ["amara@example.org", "amara-password"],
      ["hana@example.org", "hana-password"],
    ]);
    // Both records have UID 1 in their own Snoozed folder; each came back in its own Inbox only.
    // The one that came back is unread again; the one that stayed keeps its read mark.
    expect(boxes[hana.address]!.folder("INBOX").messages.map((m) => [m.subject, m.flags?.includes("\\Seen")])).toEqual([
      ["Message 2", true],
      ["Message 1", false],
    ]);
    expect(boxes[amara.address]!.folder("INBOX").messages.map((m) => [m.subject, m.flags?.includes("\\Seen")])).toEqual([
      ["Message 1", true],
      ["Message 2", false],
    ]);
    expect(await listSnoozed(hana.address)).toEqual([]);
    expect(await listSnoozed(amara.address)).toEqual([]);
  });

  it("still brings a message back, unread, when the Snoozed folder cannot hold the mark, and says so", async () => {
    const imap = mailbox();
    const t = Date.now();
    await snooze(imap, [1], t + HOUR);
    const snoozed = imap.folder("Snoozed");
    snoozed.keywordLimit = 26;
    snoozed.keywords = Array.from({ length: 26 }, (_v, i) => `$k${i}`);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await runDueSnoozes(connectTo(imap), t + HOUR);
      const back = imap.folder("INBOX").messages.find((m) => m.subject === "Message 1")!;
      expect(back.flags).not.toContain("\\Seen");
      expect(back.flags).not.toContain("$RexoSnoozed");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(await listSnoozed(hana.address)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("lets only one of many workers claim each record", async () => {
    const imap = mailbox();
    const t = Date.now();
    await snooze(imap, [1, 2], t + HOUR);
    const claims = await Promise.all(Array.from({ length: 8 }, () => claimDueSnoozes(t + HOUR)));
    expect(claims.flat().sort()).toEqual(["1:hana@example.org", "2:hana@example.org"]);
  });

  it("drops the record when the message is gone, and finds it again by Message-ID after a rebuild", async () => {
    const imap = mailbox();
    const t = Date.now();
    await snooze(imap, [1, 2], t + HOUR);
    imap.folder("Snoozed").messages = imap.folder("Snoozed").messages.filter((m) => m.uid !== 1);
    // The folder was rebuilt: same message, new UID and UIDVALIDITY.
    const two = imap.folder("Snoozed").messages[0]!;
    two.uid = 40;
    imap.folder("Snoozed").uidValidity = BigInt(9);
    await runDueSnoozes(connectTo(imap), t + HOUR);
    expect(imap.folder("INBOX").messages.map((m) => m.subject)).toEqual(["Message 2"]);
    expect(await listSnoozed(hana.address)).toEqual([]);
  });

  it("does not bring back a message taken back by hand or snoozed again for later", async () => {
    const imap = mailbox();
    const t = Date.now();
    await snooze(imap, [1, 2], t + HOUR);
    await takeSnoozed(hana.address, [1]);
    const [record] = (await listSnoozed(hana.address)).filter((r) => r.uid === 2);
    await saveSnoozed(hana.address, [{ ...record!, until: t + 5 * HOUR }]);
    await runDueSnoozes(connectTo(imap), t + HOUR);
    expect(imap.folder("Snoozed").messages).toHaveLength(2);
    await runDueSnoozes(connectTo(imap), t + 5 * HOUR);
    expect(imap.folder("Snoozed").messages.map((m) => m.uid)).toEqual([1]);
  });

  it("keeps the record and tries again later when the mail server is away or the password fails", async () => {
    const imap = mailbox();
    const t = Date.now();
    await snooze(imap, [1], t + HOUR);
    await runDueSnoozes(connectTo(imap, [], Object.assign(new Error("down"), { code: "ECONNREFUSED" })), t + HOUR);
    expect(await listSnoozed(hana.address)).toHaveLength(1);
    expect((await listSnoozed(hana.address))[0]!.attempts).toBe(1);
    // Not due again straight away: a minute of back-off.
    expect(await runDueSnoozes(connectTo(imap), t + HOUR + 1000)).toBe(0);

    const used: string[] = [];
    await runDueSnoozes(connectTo(imap, used, Object.assign(new Error("auth"), { authenticationFailed: true })), t + HOUR + 60_000);
    expect(used).toEqual(["hana-password"]);
    // The person signs in again with a new password; it replaces the kept one.
    await refreshCredential({ address: hana.address, password: "new-password" });
    expect((await loadCredential(hana.address))?.password).toBe("new-password");
    await runDueSnoozes(connectTo(imap, used), t + HOUR + 60_000 + 15 * 60_000);
    expect(used.at(-1)).toBe("new-password");
    expect(imap.folder("INBOX").messages.map((m) => m.subject)).toContain("Message 1");
    expect(await listSnoozed(hana.address)).toEqual([]);
  });

  it("gives up a week after the due time, leaving the message in Snoozed", async () => {
    const imap = mailbox();
    const t = Date.now();
    await snooze(imap, [1], t + HOUR);
    await runDueSnoozes(connectTo(imap, [], new Error("broken")), t + HOUR + GIVE_UP_MS + 1);
    expect(await listSnoozed(hana.address)).toEqual([]);
    expect(imap.folder("Snoozed").messages).toHaveLength(1);
  });

  it("puts a claim whose worker vanished back in line, and the retry is harmless", async () => {
    const imap = mailbox();
    const t = Date.now();
    await snooze(imap, [1], t + HOUR);
    expect(await claimDueSnoozes(t + HOUR)).toHaveLength(1);
    // The process died here.
    expect(await sweepStaleSnoozes(t + HOUR + 1000)).toEqual([]);
    expect(await sweepStaleSnoozes(t + HOUR + 11 * 60_000)).toEqual(["1:hana@example.org"]);
    expect(await sweepStaleSnoozes(t + HOUR + 12 * 60_000)).toEqual([]);
    await runDueSnoozes(connectTo(imap), t + HOUR + 12 * 60_000);
    expect(imap.folder("INBOX").messages.filter((m) => m.subject === "Message 1")).toHaveLength(1);
  });

  it("runs on its own from the background check, and starts only once", async () => {
    const imap = mailbox();
    await snooze(imap, [1], Date.now() + 70_000);
    await raw.zadd("rexo:webmail:snooze:due", Date.now() - 1, "1:hana@example.org");
    const stop = startSnoozeWorker(connectTo(imap), 20);
    try {
      expect(startSnoozeWorker(connectTo(imap), 20)).toBe(stop);
      for (let i = 0; i < 100 && imap.folder("Snoozed").messages.length > 0; i += 1) await new Promise((r) => setTimeout(r, 20));
      // The record said 70 seconds from now; the due entry was moved forward, and the worker trusts the record.
      expect(imap.folder("Snoozed").messages).toHaveLength(1);
      await raw.hset(
        "rexo:webmail:snooze:items:hana@example.org",
        "1",
        JSON.stringify({ ...(await listSnoozed(hana.address))[0], until: Date.now() - 1 }),
      );
      await raw.zadd("rexo:webmail:snooze:due", Date.now() - 1, "1:hana@example.org");
      for (let i = 0; i < 100 && imap.folder("Snoozed").messages.length > 0; i += 1) await new Promise((r) => setTimeout(r, 20));
      expect(imap.folder("Snoozed").messages).toHaveLength(0);
    } finally {
      stop();
    }
  });
});

describe("the kept password", () => {
  it("is sealed at rest, never shortened, and only replaced while work is pending", async () => {
    const t = Date.now();
    await refreshCredential(hana, t);
    expect(await loadCredential(hana.address)).toBeNull();
    await rememberCredential(hana, t + 30 * 24 * HOUR, t);
    await rememberCredential(hana, t + HOUR, t);
    const ttl = await raw.ttl("rexo:webmail:bgcred:hana@example.org");
    expect(ttl).toBeGreaterThan(36 * 24 * 60 * 60);
    const stored = (await raw.getBuffer("rexo:webmail:bgcred:hana@example.org"))!.toString("latin1");
    expect(stored).not.toContain("hana-password");
    expect(await loadCredential("lukas@example.com")).toBeNull();
  });
});

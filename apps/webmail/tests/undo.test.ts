import Redis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyUndo, performAction } from "@/lib/server/imap";
import { closeRedis } from "@/lib/server/redis";
import { isUndoPlan, undoForCopy, undoForFlags, undoForMove, type UndoPlan } from "@/lib/server/undo/plan";
import { saveUndo, takeUndo, UNDO_TTL_SECONDS } from "@/lib/server/undo/store";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

describe("working out how to undo", () => {
  it("only reverses flags on messages the action actually changed", () => {
    const before = [
      { uid: 1, flags: new Set(["\\Seen"]) },
      { uid: 2, flags: new Set<string>() },
      { uid: 3, flags: new Set(["\\Flagged"]) },
    ];
    expect(undoForFlags("read", "INBOX", before)).toEqual({ kind: "flags", folder: "INBOX", uids: [2, 3], flag: "\\Seen", add: false });
    expect(undoForFlags("unread", "INBOX", before)).toEqual({ kind: "flags", folder: "INBOX", uids: [1], flag: "\\Seen", add: true });
    expect(undoForFlags("flag", "INBOX", before)).toEqual({ kind: "flags", folder: "INBOX", uids: [1, 2], flag: "\\Flagged", add: false });
    expect(undoForFlags("unflag", "INBOX", before)).toEqual({ kind: "flags", folder: "INBOX", uids: [3], flag: "\\Flagged", add: true });
    // Nothing changed, nothing to undo.
    expect(undoForFlags("read", "INBOX", [{ uid: 1, flags: ["\\SEEN"] }])).toBeNull();
    expect(undoForFlags("unread", "INBOX", [{ uid: 1 }])).toBeNull();
  });

  it("moves messages back using the UIDs the server gave them in the new folder", () => {
    const map = new Map([
      [10, 501],
      [11, 502],
    ]);
    expect(undoForMove("INBOX", "Archive", [10, 11, 12], map)).toEqual({ kind: "move", folder: "Archive", uids: [501, 502], target: "INBOX" });
    // Without COPYUID there is no safe way to know which messages to move back.
    expect(undoForMove("INBOX", "Archive", [10], undefined)).toBeNull();
    expect(undoForMove("INBOX", "Archive", [10], new Map())).toBeNull();
    expect(undoForMove("INBOX", "INBOX", [10], map)).toBeNull();
  });

  it("undoes a copy by removing the copies only", () => {
    expect(undoForCopy("Projects", [4, 5], new Map([[4, 90], [5, 91]]))).toEqual({ kind: "delete", folder: "Projects", uids: [90, 91] });
    expect(undoForCopy("Projects", [4], undefined)).toBeNull();
  });

  it("accepts only well-formed plans back from storage", () => {
    expect(isUndoPlan({ kind: "move", folder: "Archive", uids: [1], target: "INBOX" })).toBe(true);
    expect(isUndoPlan({ kind: "flags", folder: "INBOX", uids: [1], flag: "\\Seen", add: true })).toBe(true);
    expect(isUndoPlan({ kind: "delete", folder: "X", uids: [1] })).toBe(true);
    expect(isUndoPlan({ kind: "flags", folder: "INBOX", uids: [1], flag: "\\Deleted", add: true })).toBe(false);
    expect(isUndoPlan({ kind: "move", folder: "A", uids: [1], target: "A" })).toBe(false);
    expect(isUndoPlan({ kind: "move", folder: "A", uids: [], target: "B" })).toBe(false);
    expect(isUndoPlan({ kind: "move", folder: "A\r\nX", uids: [1], target: "B" })).toBe(false);
    expect(isUndoPlan({ kind: "delete", folder: "A", uids: [1.5] })).toBe(false);
    expect(isUndoPlan({ kind: "rm", folder: "A", uids: [1] })).toBe(false);
    expect(isUndoPlan(null)).toBe(false);
    // Labels and snooze.
    expect(isUndoPlan({ kind: "flags", folder: "INBOX", uids: [1], flag: "$rexo_ab12cd34", add: false })).toBe(true);
    expect(isUndoPlan({ kind: "flags", folder: "INBOX", uids: [1], flag: "$rexo_AB12", add: false })).toBe(false);
    expect(isUndoPlan({ kind: "flags", folder: "INBOX", uids: [1], flag: "$Junk", add: true })).toBe(false);
    expect(isUndoPlan({ kind: "unsnooze", folder: "Snoozed", uids: [3], target: "INBOX" })).toBe(true);
    expect(isUndoPlan({ kind: "unsnooze", folder: "Snoozed", uids: [3], target: "Snoozed" })).toBe(false);
  });
});

describe("doing and undoing actions", () => {
  function mailbox() {
    return new FakeImap([
      { path: "INBOX", messages: [msg(1, "2026-12-01T10:00:00Z", { flags: ["\\Seen"] }), msg(2, "2026-12-02T10:00:00Z"), msg(3, "2026-12-03T10:00:00Z", { flags: ["\\Flagged"] })] },
      { path: "Archive", specialUse: "\\Archive", messages: [msg(40, "2026-01-01T10:00:00Z")] },
      { path: "Trash", specialUse: "\\Trash", messages: [] },
      { path: "Projects", messages: [] },
    ]);
  }
  const state = (imap: FakeImap, path: string) => imap.folder(path).messages.map((m) => `${m.subject}:${[...(m.flags ?? [])].sort().join("+")}`);

  it("archive then undo puts the same messages back, with their flags", async () => {
    const imap = mailbox();
    const before = state(imap, "INBOX");
    const result = await performAction(imap.client, { folder: "INBOX", uids: [1, 3], action: "archive" });
    expect(result.destination).toBe("Archive");
    expect(state(imap, "INBOX")).toEqual(["Message 2:"]);
    expect(result.undo).toEqual({ kind: "move", folder: "Archive", uids: [41, 42], target: "INBOX" });

    expect(await applyUndo(imap.client, result.undo!)).toBe(2);
    expect(state(imap, "INBOX").sort()).toEqual(before.sort());
    expect(state(imap, "Archive")).toEqual(["Message 40:"]);
  });

  it("delete to Trash can be undone; deleting from Trash cannot", async () => {
    const imap = mailbox();
    const moved = await performAction(imap.client, { folder: "INBOX", uids: [2], action: "delete" });
    expect(moved.undo?.kind).toBe("move");
    const gone = await performAction(imap.client, { folder: "Trash", uids: [1], action: "delete" });
    expect(gone.undo).toBeUndefined();
    expect(imap.folder("Trash").messages).toEqual([]);
    // The message was deleted for good in the meantime: undo finds nothing to move back.
    expect(await applyUndo(imap.client, moved.undo!)).toBe(0);
  });

  it("mark all read then undo leaves already-read messages read", async () => {
    const imap = mailbox();
    const result = await performAction(imap.client, { folder: "INBOX", uids: [1, 2, 3], action: "read" });
    expect(state(imap, "INBOX")).toEqual(["Message 1:\\Seen", "Message 2:\\Seen", "Message 3:\\Flagged+\\Seen"]);
    await applyUndo(imap.client, result.undo!);
    expect(state(imap, "INBOX")).toEqual(["Message 1:\\Seen", "Message 2:", "Message 3:\\Flagged"]);
  });

  it("star and unstar are undone exactly", async () => {
    const imap = mailbox();
    const star = await performAction(imap.client, { folder: "INBOX", uids: [2, 3], action: "flag" });
    expect(star.undo).toEqual({ kind: "flags", folder: "INBOX", uids: [2], flag: "\\Flagged", add: false });
    await applyUndo(imap.client, star.undo!);
    expect(state(imap, "INBOX")).toEqual(["Message 1:\\Seen", "Message 2:", "Message 3:\\Flagged"]);
    const unread = await performAction(imap.client, { folder: "INBOX", uids: [1], action: "unread" });
    await applyUndo(imap.client, unread.undo!);
    expect(state(imap, "INBOX")[0]).toBe("Message 1:\\Seen");
  });

  it("move and copy to a folder are undone", async () => {
    const imap = mailbox();
    const copy = await performAction(imap.client, { folder: "INBOX", uids: [1], action: "copy", target: "Projects" });
    expect(state(imap, "Projects")).toHaveLength(1);
    await applyUndo(imap.client, copy.undo!);
    expect(state(imap, "Projects")).toHaveLength(0);
    expect(state(imap, "INBOX")).toHaveLength(3);

    const move = await performAction(imap.client, { folder: "INBOX", uids: [2], action: "move", target: "Projects" });
    await applyUndo(imap.client, move.undo!);
    expect(state(imap, "Projects")).toHaveLength(0);
    expect(state(imap, "INBOX").sort()).toEqual(["Message 1:\\Seen", "Message 2:", "Message 3:\\Flagged"]);
  });

  it("finds moved messages by Message-ID on a server without UIDPLUS", async () => {
    const imap = mailbox();
    imap.capabilities.delete("UIDPLUS");
    const result = await performAction(imap.client, { folder: "INBOX", uids: [2], action: "archive" });
    expect(result.undo).toEqual({ kind: "move", folder: "Archive", uids: [41], target: "INBOX" });
  });

  it("reports a move the server refused instead of claiming it worked", async () => {
    const imap = mailbox();
    await expect(performAction(imap.client, { folder: "INBOX", uids: [1], action: "move", target: "Nowhere" })).rejects.toMatchObject({ status: 404 });
    imap.folders.delete("Projects");
    await expect(applyUndo(imap.client, { kind: "move", folder: "INBOX", uids: [1], target: "Projects" })).rejects.toMatchObject({ code: "undo_failed" });
  });
});

describe("undo plans on the server", () => {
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

  it("can be used once, by the mailbox that made them, for a limited time", async () => {
    const plan: UndoPlan = { kind: "move", folder: "Archive", uids: [5], target: "INBOX" };
    const id = await saveUndo("hana@example.org", plan);
    expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const ttl = await raw.ttl(`rexo:webmail:undo:hana@example.org:${id}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(UNDO_TTL_SECONDS);

    expect(await takeUndo("lukas@example.com", id)).toBeNull();
    const [a, b] = await Promise.all([takeUndo("HANA@example.org", id), takeUndo("hana@example.org", id)]);
    // Two quick presses of z, or z and the button together, undo once.
    expect([a, b].filter(Boolean)).toEqual([plan]);
    expect(await takeUndo("hana@example.org", "../../etc")).toBeNull();
  });

  it("ignores a stored plan that is not well formed", async () => {
    await raw.set("rexo:webmail:undo:hana@example.org:AAAAAAAAAAAAAAAA", JSON.stringify({ kind: "move", folder: "A", uids: [1], target: "A" }));
    expect(await takeUndo("hana@example.org", "AAAAAAAAAAAAAAAA")).toBeNull();
  });
});

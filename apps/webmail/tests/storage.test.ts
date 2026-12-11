import type { ImapFlow, QuotaResponse } from "imapflow";
import { describe, expect, it } from "vitest";
import { messageCount, permanentDeleteCount, storageLabel, storageSize } from "@/lib/client/format";
import { storageFromQuota, storageQuota } from "@/lib/server/imap";
import type { Folder } from "@/lib/shared/types";

const GB = 1024 ** 3;
const MB = 1024 ** 2;

describe("storage figures", () => {
  it("reads like the mail server counts", () => {
    expect(storageSize(0)).toBe("0 B");
    expect(storageSize(900)).toBe("900 B");
    expect(storageSize(512 * MB)).toBe("512 MB");
    expect(storageSize(1.2 * GB)).toBe("1.2 GB");
    expect(storageSize(5 * GB)).toBe("5 GB");
    expect(storageSize(25.4 * GB)).toBe("25 GB");
  });

  it("labels use against the limit, and gives nothing without a limit", () => {
    expect(storageLabel(1.2 * GB, 5 * GB)).toBe("1.2 GB of 5 GB");
    expect(storageLabel(3 * MB, 1 * GB)).toBe("3 MB of 1 GB");
    expect(storageLabel(1 * GB, 0)).toBeNull();
    expect(storageLabel(Number.NaN, 5 * GB)).toBeNull();
  });

  it("counts messages in plain English", () => {
    expect(messageCount(1)).toBe("1 message");
    expect(messageCount(0)).toBe("0 messages");
    expect(messageCount(1250)).toBe("1,250 messages");
  });
});

describe("storageFromQuota", () => {
  const quota = (storage?: { usage?: number; limit?: number }): QuotaResponse => ({ path: "INBOX", quotaRoot: "User quota", storage });

  it("passes through usage and limit in bytes", () => {
    expect(storageFromQuota(quota({ usage: 1024, limit: 5 * GB }))).toEqual({ usedBytes: 1024, limitBytes: 5 * GB });
  });

  it("shows nothing when the server has no quota extension, no storage resource or no limit", () => {
    expect(storageFromQuota(false)).toBeNull();
    expect(storageFromQuota(undefined)).toBeNull();
    expect(storageFromQuota(quota())).toBeNull();
    expect(storageFromQuota(quota({ usage: 1024 }))).toBeNull();
    expect(storageFromQuota(quota({ usage: 1024, limit: 0 }))).toBeNull();
  });

  it("asks about INBOX and treats a failed command as nothing to show", async () => {
    const asked: string[] = [];
    const working = { getQuota: async (path: string) => (asked.push(path), quota({ usage: 10, limit: 100 })) } as unknown as ImapFlow;
    expect(await storageQuota(working)).toEqual({ usedBytes: 10, limitBytes: 100 });
    expect(asked).toEqual(["INBOX"]);

    const failing = { getQuota: async () => Promise.reject(new Error("NO [SERVERBUG]")) } as unknown as ImapFlow;
    expect(await storageQuota(failing)).toBeNull();
  });
});

describe("permanentDeleteCount", () => {
  const folder = (path: string, role: Folder["role"]): Folder => ({
    path,
    name: path,
    delimiter: "/",
    parentPath: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
    role,
    selectable: true,
    total: 0,
    unread: 0,
    owner: null,
    ownerRoot: null,
  });
  const folders = [folder("INBOX", "inbox"), folder("Trash", "trash"), folder("Trash/Old", null), folder("Trashy", null)];

  it("counts only messages already in Trash or a folder inside it", () => {
    const messages = [{ folder: "Trash" }, { folder: "Trash/Old" }, { folder: "INBOX" }, { folder: "Trashy" }];
    expect(permanentDeleteCount(messages, folders)).toBe(2);
    expect(permanentDeleteCount([{ folder: "INBOX" }], folders)).toBe(0);
  });

  it("asks nothing when there is no Trash folder yet", () => {
    expect(permanentDeleteCount([{ folder: "Trash" }], [folder("INBOX", "inbox")])).toBe(0);
  });
});

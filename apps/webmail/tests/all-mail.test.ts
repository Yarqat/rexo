import { describe, expect, it } from "vitest";
import { mergeHits, searchableFolders, searchAllMail, type FolderHits } from "@/lib/server/search/all-mail";
import type { Folder } from "@/lib/shared/types";
import { FakeImap, msg } from "./helpers/fake-imap";

function folder(path: string, role: Folder["role"] = null, extra: Partial<Folder & { subscribed: boolean }> = {}): Folder & { subscribed: boolean } {
  return { path, name: path, delimiter: "/", parentPath: "", role, selectable: true, total: 0, unread: 0, owner: null, ownerRoot: null, subscribed: true, ...extra };
}

describe("which folders all mail covers", () => {
  const folders = [
    folder("INBOX", "inbox", { subscribed: false }),
    folder("Sent", "sent"),
    folder("Trash", "trash"),
    folder("Trash/Old", null, { parentPath: "Trash" }),
    folder("Junk", "junk"),
    folder("Projects"),
    folder("Hidden", null, { subscribed: false }),
    folder("Container", null, { selectable: false }),
  ];

  it("searches every subscribed folder (and always the inbox) except Trash, Junk and what is inside them", () => {
    expect(searchableFolders(folders, false)).toEqual(["INBOX", "Sent", "Projects"]);
  });

  it("includes Trash and Junk when asked", () => {
    expect(searchableFolders(folders, true)).toEqual(["INBOX", "Sent", "Trash", "Trash/Old", "Junk", "Projects"]);
  });
});

describe("merging results from several folders", () => {
  const hits = (f: string, list: Array<[uid: number, day: number]>, count = list.length): FolderHits => ({
    folder: f,
    count,
    hits: list.map(([uid, day]) => ({ folder: f, uid, date: Date.UTC(2026, 11, day) })),
  });

  it("sorts newest first across folders and pages through the merged list", () => {
    const per = [hits("INBOX", [[5, 10], [4, 3]]), hits("Sent", [[9, 11], [8, 1]]), hits("Projects", [[2, 7]])];
    const first = mergeHits(per, 1, 2);
    expect(first.items.map((h) => `${h.folder}:${h.uid}`)).toEqual(["Sent:9", "INBOX:5"]);
    expect(first.total).toBe(5);
    expect(first.truncated).toBe(false);
    expect(mergeHits(per, 2, 2).items.map((h) => `${h.folder}:${h.uid}`)).toEqual(["Projects:2", "INBOX:4"]);
    expect(mergeHits(per, 3, 2).items.map((h) => `${h.folder}:${h.uid}`)).toEqual(["Sent:8"]);
    expect(mergeHits(per, 4, 2).items).toEqual([]);
  });

  it("keeps a stable order for messages with the same date", () => {
    const per = [hits("Sent", [[1, 5]]), hits("INBOX", [[3, 5], [2, 5]])];
    expect(mergeHits(per, 1, 10).items.map((h) => `${h.folder}:${h.uid}`)).toEqual(["INBOX:3", "INBOX:2", "Sent:1"]);
  });

  it("says when a folder had more matches than were looked at, and pages only through those", () => {
    const per = [hits("INBOX", [[5, 10]], 4000), hits("Sent", [[9, 11]])];
    const merged = mergeHits(per, 1, 50);
    expect(merged.truncated).toBe(true);
    expect(merged.total).toBe(2);
  });

  it("handles no results at all", () => {
    expect(mergeHits([], 1, 50)).toEqual({ items: [], total: 0, truncated: false });
  });
});

describe("searching all mail", () => {
  function mailbox() {
    return new FakeImap([
      { path: "INBOX", specialUse: undefined, messages: [msg(1, "2026-12-01T10:00:00Z", { subject: "Invoice 1001" }), msg(2, "2026-12-05T10:00:00Z", { subject: "Lunch" }), msg(3, "2026-12-09T10:00:00Z", { subject: "Invoice 1002" })] },
      { path: "Sent", specialUse: "\\Sent", messages: [msg(7, "2026-12-06T10:00:00Z", { subject: "Re: Invoice 1001" })] },
      { path: "Archive", specialUse: "\\Archive", messages: [msg(4, "2026-11-20T10:00:00Z", { subject: "Invoice 0999" })] },
      { path: "Trash", specialUse: "\\Trash", messages: [msg(9, "2026-12-10T10:00:00Z", { subject: "Invoice draft" })] },
      { path: "Junk", specialUse: "\\Junk", messages: [msg(3, "2026-12-11T10:00:00Z", { subject: "Cheap invoice software" })] },
      { path: "Gone", broken: true, messages: [] },
    ]);
  }

  it("merges matches from every folder by date, says where each is, and skips a folder that cannot be opened", async () => {
    const imap = mailbox();
    const result = await searchAllMail(imap.runner, { text: "invoice" }, 1, 50, { includeTrashAndJunk: false });
    expect(result.folder).toBe("*");
    expect(result.items.map((m) => `${m.folder}:${m.uid}`)).toEqual(["INBOX:3", "Sent:7", "INBOX:1", "Archive:4"]);
    expect(result.items[0]!.subject).toBe("Invoice 1002");
    expect(result.items[0]!.preview).toBe("Text of message 3");
    expect(result.total).toBe(4);
    expect(result.skipped).toEqual(["Gone"]);
    expect(result.truncated).toBe(false);
    // The same UID in two folders is two different messages.
    expect(result.items.filter((m) => m.uid === 3)).toHaveLength(1);
  });

  it("includes Trash and Junk when asked", async () => {
    const result = await searchAllMail(mailbox().runner, { text: "invoice" }, 1, 50, { includeTrashAndJunk: true });
    expect(result.items.map((m) => `${m.folder}:${m.uid}`)).toEqual(["Junk:3", "Trash:9", "INBOX:3", "Sent:7", "INBOX:1", "Archive:4"]);
  });

  it("fetches full summaries only for the page shown", async () => {
    const imap = mailbox();
    const result = await searchAllMail(imap.runner, { text: "invoice" }, 2, 2, { includeTrashAndJunk: false });
    expect(result.items.map((m) => `${m.folder}:${m.uid}`)).toEqual(["INBOX:1", "Archive:4"]);
    expect(result.page).toBe(2);
  });

  it("groups a conversation across folders", async () => {
    const imap = new FakeImap([
      { path: "INBOX", messages: [msg(1, "2026-12-01T10:00:00Z", { subject: "Plan", messageId: "<root@example.org>" })] },
      { path: "Sent", specialUse: "\\Sent", messages: [msg(2, "2026-12-02T10:00:00Z", { subject: "Re: Plan", messageId: "<reply@example.org>" })] },
    ]);
    const result = await searchAllMail(imap.runner, { text: "plan" }, 1, 50, { includeTrashAndJunk: false });
    expect(result.items).toHaveLength(2);
    expect(new Set(result.items.map((m) => m.folder))).toEqual(new Set(["INBOX", "Sent"]));
  });
});

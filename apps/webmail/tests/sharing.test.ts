import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ListResponse } from "imapflow";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { folderDepth, folderLabel, permanentDeleteCount } from "@/lib/client/format";
import { sharedPrefixes, toFolder } from "@/lib/server/imap";
import { listIdentities, resolveIdentity } from "@/lib/server/sharing";
import { pickBooleans, requireId, requireQueueId, segmentAfter } from "@/lib/server/sharing-routes";
import { canChangeFolder, groupFolders, parseSharedPath, type AccessibleMailbox } from "@/lib/shared/sharing";
import type { Folder } from "@/lib/shared/types";

const PREFIXES = ["Shared/"];

function entry(path: string, options: { specialUse?: string; noselect?: boolean } = {}): ListResponse {
  const cut = path.lastIndexOf("/");
  return {
    path,
    pathAsListed: path,
    name: cut === -1 ? path : path.slice(cut + 1),
    delimiter: "/",
    parent: [],
    parentPath: cut === -1 ? "" : path.slice(0, cut),
    flags: new Set(options.noselect ? ["\\Noselect", "\\HasChildren"] : []),
    specialUse: options.specialUse,
    listed: true,
    subscribed: true,
  } as unknown as ListResponse;
}

describe("parseSharedPath", () => {
  it("splits a path in the shared namespace into the mailbox and the folder inside it", () => {
    expect(parseSharedPath("Shared/support@example.org/INBOX", PREFIXES, "/")).toEqual({ owner: "support@example.org", ownerRoot: "Shared/support@example.org", rest: "INBOX" });
    expect(parseSharedPath("Shared/Support@Example.org/Projects/2026", PREFIXES, "/")).toEqual({ owner: "support@example.org", ownerRoot: "Shared/Support@Example.org", rest: "Projects/2026" });
    expect(parseSharedPath("Shared/support@example.org", PREFIXES, "/")).toEqual({ owner: "support@example.org", ownerRoot: "Shared/support@example.org", rest: "" });
    expect(parseSharedPath("Shared", PREFIXES, "/")).toEqual({ owner: "", ownerRoot: "Shared", rest: "" });
  });

  it("leaves the person's own folders alone, including one that happens to be called Shared", () => {
    expect(parseSharedPath("INBOX", PREFIXES, "/")).toBeNull();
    expect(parseSharedPath("Sharedstuff/x", PREFIXES, "/")).toBeNull();
    // Without an announced namespace nothing is treated as shared.
    expect(parseSharedPath("Shared/support@example.org/INBOX", [], "/")).toBeNull();
  });
});

describe("toFolder", () => {
  it("marks another mailbox's folders with their owner and never as the person's own", () => {
    const inbox = toFolder(entry("Shared/support@example.org/INBOX"), PREFIXES);
    expect(inbox).toMatchObject({ name: "Inbox", role: "inbox", owner: "support@example.org", ownerRoot: "Shared/support@example.org" });
    // The shared namespace carries no special-use flags; the usual names still say what a folder is for.
    expect(toFolder(entry("Shared/support@example.org/Sent"), PREFIXES)).toMatchObject({ role: "sent", owner: "support@example.org" });
    expect(toFolder(entry("Shared/support@example.org/Trash"), PREFIXES)).toMatchObject({ role: "trash" });
    expect(toFolder(entry("Shared/support@example.org/Projects/Sent"), PREFIXES)).toMatchObject({ role: null });
    expect(toFolder(entry("Shared/support@example.org", { noselect: true }), PREFIXES)).toMatchObject({ selectable: false, owner: "support@example.org" });
    expect(toFolder(entry("Shared", { noselect: true }), PREFIXES)).toMatchObject({ owner: null, ownerRoot: "Shared" });
  });

  it("keeps the person's own folders as before", () => {
    expect(toFolder(entry("INBOX"), PREFIXES)).toMatchObject({ role: "inbox", owner: null, ownerRoot: null });
    expect(toFolder(entry("Sent", { specialUse: "\\Sent" }), PREFIXES)).toMatchObject({ role: "sent", owner: null });
    // A personal folder named like a role but without the flag is just a folder.
    expect(toFolder(entry("Projects/Sent"), PREFIXES)).toMatchObject({ role: null });
  });

  it("reads the shared namespace from the server's NAMESPACE answer", () => {
    expect(sharedPrefixes({ namespaces: { personal: [{ prefix: "", delimiter: "/" }], other: [{ prefix: "Shared/", delimiter: "/" }], shared: false } })).toEqual(["Shared/"]);
    expect(sharedPrefixes({ namespaces: { personal: [], other: false, shared: false } })).toEqual([]);
    expect(sharedPrefixes({ namespaces: undefined })).toEqual([]);
  });
});

const support: AccessibleMailbox = { address: "support@example.org", displayName: "Support", shared: true, rights: { read: true, write: true, sendAs: true, sendOnBehalf: false } };
const boss: AccessibleMailbox = { address: "boss@example.org", displayName: "Bea Boss", shared: false, rights: { read: true, write: false, sendAs: false, sendOnBehalf: true } };

function listing(): Folder[] {
  return [
    entry("INBOX"),
    entry("Sent", { specialUse: "\\Sent" }),
    entry("Trash", { specialUse: "\\Trash" }),
    entry("Projects"),
    entry("Shared", { noselect: true }),
    entry("Shared/support@example.org", { noselect: true }),
    entry("Shared/support@example.org/INBOX"),
    entry("Shared/support@example.org/Trash"),
    entry("Shared/support@example.org/Cases"),
    entry("Shared/support@example.org/Cases/Open"),
    entry("Shared/boss@example.org", { noselect: true }),
    entry("Shared/boss@example.org/INBOX"),
    entry("Shared/nobody-known@example.org", { noselect: true }),
    entry("Shared/nobody-known@example.org/INBOX"),
  ].map((e) => toFolder(e, PREFIXES));
}

describe("groupFolders", () => {
  it("puts each other mailbox under its own heading, named from the API", () => {
    const { own, shared } = groupFolders(listing(), [support, boss]);
    expect(own.map((f) => f.path)).toEqual(["INBOX", "Sent", "Trash", "Projects"]);
    expect(shared.map((g) => [g.label, g.shared, g.rights?.write ?? null])).toEqual([
      ["Bea Boss", false, false],
      ["nobody-known@example.org", false, null],
      ["Support", true, true],
    ]);
    expect(shared.find((g) => g.owner === "support@example.org")!.folders.map((f) => f.path)).toEqual([
      "Shared/support@example.org/INBOX",
      "Shared/support@example.org/Trash",
      "Shared/support@example.org/Cases",
      "Shared/support@example.org/Cases/Open",
    ]);
  });

  it("still shows other mailboxes, under their addresses, when the API cannot be reached", () => {
    const { shared } = groupFolders(listing(), []);
    expect(shared.map((g) => g.label)).toEqual(["boss@example.org", "nobody-known@example.org", "support@example.org"]);
  });

  it("indents folders from the mailbox heading and labels them with the mailbox in mixed lists", () => {
    const folders = listing();
    const byPath = (p: string) => folders.find((f) => f.path === p)!;
    expect(folderDepth(byPath("Shared/support@example.org/INBOX"))).toBe(0);
    expect(folderDepth(byPath("Shared/support@example.org/Cases/Open"))).toBe(1);
    expect(folderDepth(byPath("Projects"))).toBe(0);
    expect(folderLabel(byPath("Shared/support@example.org/INBOX"))).toBe("Inbox (support@example.org)");
    expect(folderLabel(byPath("INBOX"))).toBe("Inbox");
  });
});

describe("rights in the interface", () => {
  it("allows moving and deleting only where the person may write", () => {
    const folders = listing();
    const byPath = (p: string) => folders.find((f) => f.path === p)!;
    expect(canChangeFolder(byPath("INBOX"), [])).toBe(true);
    expect(canChangeFolder(byPath("Shared/support@example.org/INBOX"), [support, boss])).toBe(true);
    expect(canChangeFolder(byPath("Shared/boss@example.org/INBOX"), [support, boss])).toBe(false);
    // Not known: the mail server decides.
    expect(canChangeFolder(byPath("Shared/nobody-known@example.org/INBOX"), [support, boss])).toBe(true);
  });

  it("asks before a delete that is permanent, in the right mailbox's Trash", () => {
    const folders = listing();
    // Deleting in a shared mailbox moves to its Trash, not the person's.
    expect(permanentDeleteCount([{ folder: "Shared/support@example.org/INBOX" }], folders)).toBe(0);
    expect(permanentDeleteCount([{ folder: "Shared/support@example.org/Trash" }], folders)).toBe(1);
    // A mailbox without a Trash deletes for good.
    expect(permanentDeleteCount([{ folder: "Shared/boss@example.org/INBOX" }], folders)).toBe(1);
    expect(permanentDeleteCount([{ folder: "INBOX" }, { folder: "Trash" }], folders)).toBe(1);
  });
});

describe("sharing route helpers", () => {
  it("accept only well-formed ids and pass on only real booleans", () => {
    const url = new URL("https://mail.example.org/mailapi/sharing/moderation/0f8b2c1e-1d2a-4c3b-9a7e-123456789abc/AB12CD34EF");
    expect(requireId(segmentAfter(url, "moderation"), "group")).toBe("0f8b2c1e-1d2a-4c3b-9a7e-123456789abc");
    expect(requireQueueId(segmentAfter(url, "moderation", 2))).toBe("AB12CD34EF");
    expect(() => requireId("../me", "group")).toThrow();
    expect(() => requireQueueId("ab12; rm -rf")).toThrow();
    expect(pickBooleans({ read: true, sendOnBehalf: "yes", write: true }, ["read", "sendOnBehalf"] as const)).toEqual({ read: true });
  });
});

/* ------------------- The identities call against a stand-in for the API ------------------- */

describe("identities from the API", () => {
  let server: Server;
  let base = "";
  let seen: Array<{ url: string; headers: IncomingMessage["headers"] }> = [];
  let answer: { status: number; body: unknown } = { status: 200, body: { items: [] } };
  const saved = { url: process.env.REXO_API_INTERNAL_URL, token: process.env.REXO_INTERNAL_TOKEN };

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ url: req.url ?? "", headers: req.headers });
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.REXO_API_INTERNAL_URL = base;
    process.env.REXO_INTERNAL_TOKEN = "t".repeat(64);
  });
  afterEach(() => {
    seen = [];
  });
  afterAll(async () => {
    for (const [key, value] of [["REXO_API_INTERNAL_URL", saved.url], ["REXO_INTERNAL_TOKEN", saved.token]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("asks the API for the signed-in mailbox and checks the choice against its answer", async () => {
    answer = {
      status: 200,
      body: {
        items: [
          { address: "hana@example.org", displayName: "", kind: "own" },
          { address: "support@example.org", displayName: "Support", kind: "send_as" },
          { address: "bad", kind: "nonsense" },
        ],
      },
    };
    await expect(resolveIdentity("hana@example.org", "support@example.org")).resolves.toEqual({ address: "support@example.org", displayName: "Support", onBehalf: false });
    expect(seen[0]!.url).toBe("/api/v1/internal/sharing/identities");
    expect(seen[0]!.headers["x-rexo-mailbox"]).toBe("hana@example.org");
    await expect(resolveIdentity("hana@example.org", "other@example.org")).rejects.toMatchObject({ status: 403 });
    expect((await listIdentities("hana@example.org")).map((i) => i.address)).toEqual(["hana@example.org", "support@example.org"]);
  });

  it("refuses another address when the API answers with an error", async () => {
    answer = { status: 500, body: { error: { code: "internal", message: "boom" } } };
    await expect(resolveIdentity("hana@example.org", "support@example.org")).rejects.toMatchObject({ status: 503, code: "identities_unavailable" });
    expect(await listIdentities("hana@example.org")).toEqual([{ address: "hana@example.org", displayName: "", kind: "own" }]);
  });
});

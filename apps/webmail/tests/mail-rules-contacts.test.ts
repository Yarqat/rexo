import type { ImapFlow } from "imapflow";
import { describe, expect, it } from "vitest";
import { gatherContacts } from "@/lib/server/mail-rules/contacts";

/** Just enough of an IMAP connection: one Sent folder holding the given messages, oldest first. */
function fakeClient(messages: Array<{ to?: string[]; cc?: string[] }>) {
  const calls: string[] = [];
  const client = {
    mailbox: { exists: messages.length },
    list: async () => [{ path: "Sent", name: "Sent", delimiter: "/", parentPath: "", specialUse: "\\Sent", flags: new Set<string>() }],
    mailboxCreate: async () => {
      throw new Error("should not create");
    },
    getMailboxLock: async (path: string, options: { readOnly?: boolean }) => {
      calls.push(`lock ${path} ${options.readOnly ? "read-only" : "read-write"}`);
      return { release: () => calls.push("release") };
    },
    fetch: async function* (range: string) {
      calls.push(`fetch ${range}`);
      const first = Number(range.split(":")[0]);
      for (const m of messages.slice(first - 1)) {
        yield { envelope: { to: (m.to ?? []).map((address) => ({ address })), cc: (m.cc ?? []).map((address) => ({ address })) } };
      }
    },
  };
  return { client: client as unknown as ImapFlow, calls };
}

describe("people this mailbox has written to", () => {
  it("are taken from To and Cc of sent mail, newest first, without duplicates or the person's own addresses", async () => {
    const { client, calls } = fakeClient([
      { to: ["Old@Example.com"], cc: ["hana@example.org"] },
      { to: ["new@example.net", "old@example.com"], cc: ["sales@example.org", "not an address"] },
    ]);
    const people = await gatherContacts(client, ["hana@example.org", "sales@example.org"]);
    expect(people).toEqual(["new@example.net", "old@example.com"]);
    expect(calls).toEqual(["lock Sent read-only", "fetch 1:*", "release"]);
  });

  it("reads only the most recent thousand messages", async () => {
    const many = Array.from({ length: 1500 }, (_, i) => ({ to: [`p${i}@example.com`] }));
    const { client, calls } = fakeClient(many);
    const people = await gatherContacts(client, []);
    expect(calls).toContain("fetch 501:*");
    expect(people[0]).toBe("p1499@example.com");
    expect(people).toHaveLength(1000);
  });

  it("is empty for an empty Sent folder", async () => {
    const { client } = fakeClient([]);
    expect(await gatherContacts(client, [])).toEqual([]);
  });
});

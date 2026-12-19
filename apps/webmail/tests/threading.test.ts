import { describe, expect, it } from "vitest";
import { assignThreads, normaliseMessageId, parseMessageIds, type Threadable } from "@/lib/server/threading";

const msg = (key: string, messageId: string, inReplyTo = "", references: string[] = []): Threadable => ({ key, messageId, inReplyTo, references });

function groups(messages: Threadable[]): string[][] {
  const threads = assignThreads(messages);
  const byThread = new Map<string, string[]>();
  for (const m of messages) {
    const id = threads.get(m.key)!;
    byThread.set(id, [...(byThread.get(id) ?? []), m.key]);
  }
  return [...byThread.values()].map((g) => g.sort()).sort((a, b) => a[0]!.localeCompare(b[0]!));
}

describe("parseMessageIds", () => {
  it("reads ids from a folded References header", () => {
    expect(parseMessageIds("<a@example.org>\r\n <B@Example.org>\t<c@example.org>")).toEqual(["a@example.org", "b@example.org", "c@example.org"]);
  });

  it("ignores text that is not an id and removes repeats", () => {
    expect(parseMessageIds("your message of Monday <a@example.org> (see <a@example.org>) < broken > <>")).toEqual(["a@example.org"]);
    expect(parseMessageIds("")).toEqual([]);
    expect(parseMessageIds(undefined)).toEqual([]);
  });

  it("normalises a single id", () => {
    expect(normaliseMessageId(" <ABC@Example.ORG> ")).toBe("abc@example.org");
    expect(normaliseMessageId("no brackets")).toBe("");
  });
});

describe("assignThreads", () => {
  it("joins a reply to its parent through In-Reply-To", () => {
    expect(groups([msg("1", "a@x"), msg("2", "b@x", "a@x"), msg("3", "c@x")])).toEqual([["1", "2"], ["3"]]);
  });

  it("joins a whole chain through References", () => {
    expect(groups([msg("1", "a@x"), msg("2", "b@x", "a@x", ["a@x"]), msg("3", "c@x", "b@x", ["a@x", "b@x"]), msg("4", "d@x", "c@x", ["a@x", "b@x", "c@x"])])).toEqual([["1", "2", "3", "4"]]);
  });

  it("joins two replies whose common parent is not in the list", () => {
    // The original was deleted or lives in another folder.
    expect(groups([msg("1", "b@x", "gone@x", ["gone@x"]), msg("2", "c@x", "gone@x", ["gone@x"])])).toEqual([["1", "2"]]);
  });

  it("joins branches of the same conversation", () => {
    expect(groups([msg("1", "root@x"), msg("2", "left@x", "root@x", ["root@x"]), msg("3", "right@x", "root@x", ["root@x"]), msg("4", "leaf@x", "left@x", ["root@x", "left@x"])])).toEqual([["1", "2", "3", "4"]]);
  });

  it("does not join messages that merely share a subject", () => {
    expect(groups([msg("1", "a@x"), msg("2", "b@x"), msg("3", "c@x")])).toEqual([["1"], ["2"], ["3"]]);
  });

  it("keeps messages without a Message-ID apart", () => {
    expect(groups([msg("1", ""), msg("2", ""), msg("3", "a@x")])).toEqual([["1"], ["2"], ["3"]]);
  });

  it("still threads a message without a Message-ID that names its parent", () => {
    expect(groups([msg("1", "a@x"), msg("2", "", "a@x")])).toEqual([["1", "2"]]);
  });

  it("ignores a message that refers to itself", () => {
    expect(groups([msg("1", "a@x", "a@x", ["a@x"]), msg("2", "b@x")])).toEqual([["1"], ["2"]]);
  });

  it("puts two copies of the same message in one thread", () => {
    expect(groups([msg("INBOX:1", "a@x"), msg("Sent:9", "a@x")])).toEqual([["INBOX:1", "Sent:9"]]);
  });

  it("gives the same thread id regardless of the order of the input", () => {
    const list = [msg("1", "a@x"), msg("2", "b@x", "a@x", ["a@x"]), msg("3", "c@x", "b@x", ["a@x", "b@x"]), msg("4", "z@x")];
    const forward = assignThreads(list);
    const backward = assignThreads([...list].reverse());
    for (const m of list) expect(backward.get(m.key)).toBe(forward.get(m.key));
    expect(forward.get("1")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("handles a very long chain", () => {
    const chain: Threadable[] = [];
    for (let i = 0; i < 5000; i += 1) chain.push(msg(String(i), `m${i}@x`, i ? `m${i - 1}@x` : "", i ? [`m${i - 1}@x`] : []));
    expect(new Set(assignThreads(chain).values()).size).toBe(1);
  });
});

import type { SearchObject } from "imapflow";
import imapCompiler from "imapflow/lib/handler/imap-compiler.js";
import imapParser from "imapflow/lib/handler/imap-parser.js";
import { searchCompiler } from "imapflow/lib/search-compiler.js";
import { describe, expect, it } from "vitest";
import { compileQuery } from "@/lib/server/imap";
import { allOf, compileTerms, NO_SUCH_LABEL, parseSearch, parseSize } from "@/lib/server/search-syntax";

/** What imapflow would actually send for a search object. */
async function wire(query: SearchObject): Promise<string> {
  const attributes = searchCompiler({ enabled: new Set(), capabilities: new Map() } as never, query);
  const out = await imapCompiler({ tag: "A1", command: "UID SEARCH", attributes } as never, { asArray: false, isLogging: false } as never);
  return Buffer.isBuffer(out) ? out.toString("latin1") : String(out);
}

describe("parsing the search box", () => {
  it("understands the keyed terms, phrases, negation and plain words", () => {
    expect(parseSearch('from:amara to:hana@example.org cc:lukas subject:"signed lease" has:attachment is:unread label:Travel before:2026-12-01 after:2026-11-01 larger:5M "exact words" -spam invoice')).toEqual([
      { field: "from", value: "amara", negated: false },
      { field: "to", value: "hana@example.org", negated: false },
      { field: "cc", value: "lukas", negated: false },
      { field: "subject", value: "signed lease", negated: false },
      { field: "has", value: "attachment", negated: false },
      { field: "is", value: "unread", negated: false },
      { field: "label", value: "Travel", negated: false },
      { field: "before", value: "2026-12-01", negated: false },
      { field: "after", value: "2026-11-01", negated: false },
      { field: "larger", value: "5M", negated: false },
      { field: "phrase", value: "exact words", negated: false },
      { field: "text", value: "spam", negated: true },
      { field: "text", value: "invoice", negated: false },
    ]);
    expect(parseSearch("-from:boss is:STARRED is:pinned is:read")).toEqual([
      { field: "from", value: "boss", negated: true },
      { field: "is", value: "starred", negated: false },
      { field: "is", value: "pinned", negated: false },
      { field: "is", value: "read", negated: false },
    ]);
  });

  it("treats unknown keys and unusable values as plain words", () => {
    expect(parseSearch("x:y in:inbox is:important before:yesterday larger:huge has:pdf")).toEqual([
      { field: "text", value: "x:y", negated: false },
      { field: "text", value: "in:inbox", negated: false },
      { field: "text", value: "is:important", negated: false },
      { field: "text", value: "before:yesterday", negated: false },
      { field: "text", value: "larger:huge", negated: false },
      { field: "text", value: "has:pdf", negated: false },
    ]);
    expect(parseSearch("before:2026-02-30")).toEqual([{ field: "text", value: "before:2026-02-30", negated: false }]);
    expect(parseSearch("   ")).toEqual([]);
    expect(parseSearch("-")).toEqual([]);
  });

  it("limits terms, term length and strips control characters", () => {
    expect(parseSearch(Array.from({ length: 50 }, (_v, i) => `w${i}`).join(" "))).toHaveLength(30);
    expect(parseSearch(`"${"a".repeat(500)}"`)[0]!.value).toHaveLength(200);
    expect(parseSearch('subject:"a\r\nb\u0000c"')).toEqual([{ field: "subject", value: "a b c", negated: false }]);
  });

  it("reads sizes", () => {
    expect(parseSize("5M")).toBe(5 * 1024 * 1024);
    expect(parseSize("500k")).toBe(500 * 1024);
    expect(parseSize("2GB")).toBe(2 * 1024 ** 3);
    expect(parseSize("10")).toBe(10);
    expect(parseSize("0")).toBeNull();
    expect(parseSize("9G")).toBeNull();
    expect(parseSize("-5M")).toBeNull();
  });
});

describe("compiling to imapflow search objects", () => {
  it("builds the keys for each term", () => {
    const { search, attachments } = compileTerms(parseSearch("from:amara is:unread is:pinned larger:1k after:2026-11-01 before:2026-12-01 label:travel"), {
      labelId: (name) => (name.toLowerCase() === "travel" ? "ab12cd34" : null),
    });
    expect(attachments).toBeNull();
    expect(search).toEqual({
      from: "amara",
      seen: false,
      keyword: "$RexoPinned",
      larger: 1024,
      since: new Date("2026-11-01T00:00:00Z"),
      before: new Date("2026-12-01T00:00:00Z"),
      // Two keywords cannot share one object: the second is added as NOT NOT.
      not: { not: { keyword: "$rexo_ab12cd34" } },
    } as SearchObject);
  });

  it("joins repeated keys and negations correctly", () => {
    const two = compileTerms(parseSearch("lease keys")).search;
    expect(two).toEqual({ or: [{ subject: "lease" }, { from: "lease" }, { body: "lease" }], not: { not: { or: [{ subject: "keys" }, { from: "keys" }, { body: "keys" }] } } });
    expect(compileTerms(parseSearch("-spam -from:boss")).search).toEqual({ not: { or: [{ or: [{ subject: "spam" }, { from: "spam" }, { body: "spam" }] }, { from: "boss" }] } });
    expect(allOf([{ from: "a" }, { to: "b" }])).toEqual({ from: "a", to: "b" });
    expect(allOf([{}, { from: "a" }])).toEqual({ from: "a" });
  });

  it("finds nothing for a label that does not exist, and asks for the attachment check", () => {
    expect(compileTerms(parseSearch("label:nope")).search).toEqual({ keyword: NO_SUCH_LABEL });
    const files = compileTerms(parseSearch("has:attachment report"));
    expect(files.attachments).toBe("with");
    expect(compileTerms(parseSearch("-has:attachment")).attachments).toBe("without");
  });

  it("combines the search text with the other search fields", () => {
    const q = compileQuery({ text: "from:amara", subject: "lease", unread: true });
    expect(q.search).toEqual({ from: "amara", subject: "lease", seen: false });
    // The same key twice (from: in the box and the From field) still means both.
    const both = compileQuery({ text: "from:amara", from: "example.org" });
    expect(both.search).toEqual({ from: "amara", not: { not: { from: "example.org" } } });
  });
});

describe("search text cannot become IMAP syntax", () => {
  const hostile = [
    'a") OR ALL ("',
    "x\r\nA2 LOGOUT",
    "ALL",
    "{5}\r\nhello",
    '\\" UNDELETED',
    "NOT SEEN",
    "* OK",
    ")(",
  ];

  /**
   * Reads a compiled SEARCH back the way a server would and walks its
   * grammar: every search key must be one we chose, and each value sits
   * where a value belongs. Returns the values in order.
   */
  async function readBack(sent: string): Promise<string[]> {
    const parsed = (await imapParser(Buffer.from(sent, "latin1"))) as { attributes: unknown[] };
    const tokens = parsed.attributes as Array<{ type: string; value: string } | unknown[]>;
    const values: string[] = [];
    let i = 0;
    const take = () => tokens[i++];
    const key = (t: unknown) => (t && !Array.isArray(t) && (t as { type: string }).type === "ATOM" ? (t as { value: string }).value.toUpperCase() : null);
    // UID SEARCH: the parser reads "UID" as the command and "SEARCH" as the first attribute.
    if (key(tokens[0]) === "SEARCH") i += 1;
    if (key(tokens[i]) === "CHARSET") i += 2;
    const expr = (): void => {
      const t = take();
      if (Array.isArray(t)) throw new Error("unexpected list");
      const k = key(t);
      if (k === "OR") return expr(), expr();
      if (k === "NOT") return expr();
      if (k === "SUBJECT" || k === "FROM" || k === "BODY" || k === "TO" || k === "CC") {
        const v = take() as { value: string };
        values.push(Buffer.isBuffer(v.value) ? v.value.toString("utf8") : String(v.value));
        return;
      }
      throw new Error(`unexpected search key ${JSON.stringify(t)}`);
    };
    while (i < tokens.length) expr();
    return values;
  }

  for (const value of hostile) {
    it(`keeps ${JSON.stringify(value)} as values only`, async () => {
      // From the Subject field: exactly one value, the text itself (line breaks become spaces).
      const field = await wire(compileQuery({ subject: value }).search);
      expect(field.split("\r\n").filter(Boolean)).toHaveLength(1);
      expect(await readBack(field)).toEqual([value.replace(/[\r\n\0]+/g, " ").trim()]);
      // From the search box: however the text splits into terms, every piece stays a value.
      const box = await wire(compileQuery({ text: `subject:"${value}" ${value}` }).search);
      expect(box.split("\r\n").filter(Boolean)).toHaveLength(1);
      await expect(readBack(box)).resolves.toBeInstanceOf(Array);
    });
  }

  it("sends plain words only as the values of SUBJECT, FROM and BODY", async () => {
    const sent = await wire(compileQuery({ text: "ALL DELETED" }).search);
    // In IMAP a search key's argument is a value even when it looks like a key.
    expect(await readBack(sent)).toEqual(["ALL", "ALL", "ALL", "DELETED", "DELETED", "DELETED"]);
  });
});

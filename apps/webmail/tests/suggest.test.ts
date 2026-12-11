import Redis from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addressBookSource, cleanEntries, fetchSuggestions, historySource } from "@/lib/client/suggest-sources";
import { collectContacts, indexAge, loadContacts, mergeContacts, refreshContactIndex, suggestContacts } from "@/lib/server/contacts/index";
import { closeRedis } from "@/lib/server/redis";
import {
  addressesIn,
  applySuggestion,
  contactScore,
  currentToken,
  isAutomatedAddress,
  matchTier,
  mergeSuggestions,
  rankContacts,
  type ContactStats,
} from "@/lib/shared/suggest";
import { FakeImap, msg } from "./helpers/fake-imap";
import { startRedis, TEST_SECRET, type TestRedis } from "./helpers/redis";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function stats(email: string, name: string, s: Partial<ContactStats> = {}): ContactStats {
  return { email, name, sent: 0, lastSent: 0, received: 0, lastReceived: 0, ...s };
}

describe("ranking suggestions", () => {
  it("puts people you write to above people who only write to you", () => {
    const list = [
      stats("newsletter@example.com", "Mara Weekly", { received: 40, lastReceived: NOW - DAY }),
      stats("mara@example.org", "Mara Lind", { sent: 3, lastSent: NOW - 2 * DAY }),
    ];
    expect(rankContacts(list, "mar", NOW).map((s) => s.email)).toEqual(["mara@example.org", "newsletter@example.com"]);
  });

  it("prefers recent contact over the same amount long ago", () => {
    const list = [stats("old@example.org", "Sam Old", { sent: 10, lastSent: NOW - 400 * DAY }), stats("new@example.org", "Sam New", { sent: 10, lastSent: NOW - 3 * DAY })];
    expect(rankContacts(list, "sam", NOW).map((s) => s.email)).toEqual(["new@example.org", "old@example.org"]);
    expect(contactScore(list[1]!, NOW)).toBeGreaterThan(contactScore(list[0]!, NOW));
  });

  it("prefers frequent contact when both are equally recent", () => {
    const list = [stats("once@example.org", "Kim A", { sent: 1, lastSent: NOW - DAY }), stats("often@example.org", "Kim B", { sent: 25, lastSent: NOW - DAY })];
    expect(rankContacts(list, "kim", NOW)[0]!.email).toBe("often@example.org");
  });

  it("still finds people from long ago, ordered by how much you dealt with them", () => {
    const list = [stats("a@example.org", "Old A", { sent: 2, lastSent: NOW - 5000 * DAY }), stats("b@example.org", "Old B", { sent: 9, lastSent: NOW - 5000 * DAY })];
    expect(rankContacts(list, "old", NOW).map((s) => s.email)).toEqual(["b@example.org", "a@example.org"]);
  });

  it("ranks a match at the start of a word above one in the middle, whatever the score", () => {
    const list = [stats("joanna@example.org", "Joanna Field", { sent: 50, lastSent: NOW }), stats("anna@example.org", "Anna Berg", { sent: 1, lastSent: NOW - 90 * DAY })];
    expect(rankContacts(list, "anna", NOW).map((s) => s.email)).toEqual(["anna@example.org", "joanna@example.org"]);
  });

  it("matches the start of the address, any word of the name, later address parts, accents and several words", () => {
    const e = { email: "lukas.brandt@example.com", name: "Lukas Brändt" };
    expect(matchTier(e, "luk")).toBe(0);
    expect(matchTier(e, "brandt")).toBe(0);
    expect(matchTier(e, "BRÄ")).toBe(0);
    expect(matchTier(e, "example")).toBe(1);
    expect(matchTier(e, "kas")).toBe(2);
    expect(matchTier(e, "lukas bra")).toBe(0);
    expect(matchTier(e, "lukas mei")).toBeNull();
    expect(matchTier(e, "zoe")).toBeNull();
    expect(matchTier(e, "   ")).toBeNull();
    expect(matchTier({ email: "zoe@example.org", name: "Zoë Adler" }, "zoe a")).toBe(0);
  });

  it("limits the number of suggestions", () => {
    const list = Array.from({ length: 30 }, (_v, i) => stats(`p${i}@example.org`, `Pat ${i}`, { sent: i + 1, lastSent: NOW }));
    expect(rankContacts(list, "pat", NOW)).toHaveLength(8);
    expect(rankContacts(list, "pat", NOW, 3).map((s) => s.email)).toEqual(["p29@example.org", "p28@example.org", "p27@example.org"]);
  });
});

describe("merging suggestion sources", () => {
  it("keeps one entry per address, the history score, and a name from the address book when history has none", () => {
    const history = [
      { name: "", email: "Lukas@Example.com", score: 6 },
      { name: "Mei Chen", email: "mei@example.com", score: 1 },
    ];
    const book = [
      { name: "Lukas Brandt", email: "lukas@example.com" },
      { name: "Luisa Park", email: "luisa@example.com" },
    ];
    const merged = mergeSuggestions([history, book], "lu");
    expect(merged.map((s) => [s.email, s.name])).toEqual([
      ["Lukas@Example.com", "Lukas Brandt"],
      ["luisa@example.com", "Luisa Park"],
    ]);
  });

  it("ranks address-book-only entries below recent history but above stale contacts", () => {
    const history = [
      { name: "Ali Recent", email: "ali.recent@example.org", score: contactScore(stats("x", "x", { received: 1, lastReceived: NOW - DAY }), NOW) },
      { name: "Ali Stale", email: "ali.stale@example.org", score: contactScore(stats("x", "x", { received: 3, lastReceived: NOW - 900 * DAY }), NOW) },
    ];
    const merged = mergeSuggestions([history, [{ name: "Ali Book", email: "ali.book@example.org" }]], "ali");
    expect(merged.map((s) => s.name)).toEqual(["Ali Recent", "Ali Book", "Ali Stale"]);
  });

  it("leaves out addresses already in the field and entries that are not addresses", () => {
    const merged = mergeSuggestions([[{ name: "A", email: "a@example.org" }, { name: "B", email: "b@example.org" }, { name: "Junk", email: "not-an-address" }]], "", {
      exclude: ["A@example.org"],
    });
    expect(merged).toEqual([]);
    const typed = mergeSuggestions([[{ name: "Ann", email: "ann@example.org" }, { name: "Ann B", email: "annb@example.org" }]], "ann", { exclude: ["ann@example.org"] });
    expect(typed.map((s) => s.email)).toEqual(["annb@example.org"]);
  });

  it("accepts the address book's answer as a list or as { items }, keeping only well-formed entries", () => {
    expect(cleanEntries([{ name: "A", email: "a@example.org" }, { email: "bad" }, null, "x"])).toEqual([{ name: "A", email: "a@example.org" }]);
    expect(cleanEntries({ items: [{ name: 5, email: " b@example.org ", score: 2 }] })).toEqual([{ name: "", email: "b@example.org", score: 2 }]);
    expect(cleanEntries({ error: "x" })).toEqual([]);
  });
});

describe("asking every source", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("merges history with the address book, and stops asking an address book that does not exist", async () => {
    const calls: string[] = [];
    let bookStatus = 404;
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      if (u.startsWith("/mailapi/suggest")) return Response.json({ items: [{ name: "Lukas Brandt", email: "lukas@example.com", score: 3 }] });
      return bookStatus === 200 ? Response.json([{ name: "Luisa Park", email: "luisa@example.com" }]) : new Response("Not found", { status: bookStatus });
    }) as typeof fetch;

    const first = await fetchSuggestions("lu", new AbortController().signal, []);
    expect(first.map((s) => s.email)).toEqual(["lukas@example.com"]);
    bookStatus = 200;
    const second = await fetchSuggestions("lu", new AbortController().signal, []);
    // After a 404 the address book is not asked again until the page is reloaded.
    expect(second.map((s) => s.email)).toEqual(["lukas@example.com"]);
    expect(calls.filter((c) => c.startsWith("/mailapi/workspace/contacts/suggest"))).toEqual(["/mailapi/workspace/contacts/suggest?q=lu"]);
  });

  it("carries on when a source fails, and merges an address book that answers", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("offline");
    }) as typeof fetch;
    const book = { id: "book", fetch: async () => [{ name: "Luisa Park", email: "luisa@example.com", score: 999 }] };
    // A source's own scores are not trusted to be on the same scale; the real address-book source strips them.
    const found = await fetchSuggestions("lu", new AbortController().signal, [], [historySource, book]);
    expect(found.map((s) => s.email)).toEqual(["luisa@example.com"]);
    expect(addressBookSource.id).toBe("address-book");
  });
});

describe("typing in a recipient field", () => {
  it("works on the address after the last comma and keeps earlier ones", () => {
    expect(currentToken("Mei <mei@example.com>, luk")).toEqual({ start: 22, token: "luk" });
    expect(currentToken("luk")).toEqual({ start: 0, token: "luk" });
    expect(addressesIn('"Chen, Mei" <Mei@Example.com>; lukas@example.com, lu')).toEqual(["mei@example.com", "lukas@example.com"]);
  });

  it("replaces what was typed with the chosen address, quoting names that need it", () => {
    expect(applySuggestion("Mei <mei@example.com>, luk", { name: "Lukas Brandt", email: "lukas@example.com" })).toBe("Mei <mei@example.com>, Lukas Brandt <lukas@example.com>, ");
    expect(applySuggestion("bra", { name: "Brandt, Lukas", email: "lukas@example.com" })).toBe('"Brandt, Lukas" <lukas@example.com>, ');
    expect(applySuggestion("x", { name: "", email: "x@example.org" })).toBe("x@example.org, ");
  });
});

describe("collecting contacts from headers", () => {
  it("counts everyone a sent message went to, once per message, without yourself", () => {
    const rows = [
      { envelope: { date: new Date(NOW - DAY), to: [{ name: "Lukas", address: "Lukas@Example.com" }, { address: "hana@example.org" }], cc: [{ address: "lukas@example.com" }], bcc: [{ name: "Mei", address: "mei@example.com" }] } },
      { envelope: { date: new Date(NOW - 3 * DAY), to: [{ name: "Lukas B.", address: "lukas@example.com" }] } },
    ];
    const out = collectContacts(rows, "sent", "Hana@example.org");
    expect([...out.keys()].sort()).toEqual(["lukas@example.com", "mei@example.com"]);
    // The newest name wins.
    expect(out.get("lukas@example.com")).toEqual({ name: "Lukas", sent: 2, lastSent: NOW - DAY, received: 0, lastReceived: 0 });
  });

  it("counts senders of received mail, skipping addresses that cannot be replied to", () => {
    const rows = [
      { envelope: { date: new Date(NOW), from: [{ name: "Shop", address: "no-reply@shop.example" }] } },
      { envelope: { date: new Date(NOW), from: [{ name: "Ops", address: "mailer-daemon@example.org" }] } },
      { envelope: { date: new Date(NOW), from: [{ name: "Ana", address: "ana@example.net" }] }, internalDate: new Date(NOW - DAY) },
    ];
    const out = collectContacts(rows, "received", "hana@example.org");
    expect([...out.keys()]).toEqual(["ana@example.net"]);
    expect(isAutomatedAddress("noreply+abc@x.example")).toBe(true);
    expect(isAutomatedAddress("bounces-123@x.example")).toBe(true);
    expect(isAutomatedAddress("bouncer@x.example")).toBe(false);
    expect(isAutomatedAddress("bounces@x.example")).toBe(true);
    expect(isAutomatedAddress("norelly@x.example")).toBe(false);
  });

  it("never lets a date in the future put someone at the top for ever", () => {
    const out = collectContacts([{ envelope: { date: new Date(Date.now() + 365 * DAY), to: [{ address: "x@example.org" }] } }], "sent", "me@example.org");
    expect(out.get("x@example.org")!.lastSent).toBeLessThanOrEqual(Date.now());
  });
});

describe("the contact index in Redis", () => {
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

  it("adds counts atomically and keeps the latest dates and names", async () => {
    await mergeContacts("hana@example.org", new Map([["lukas@example.com", { name: "Lukas", sent: 2, lastSent: NOW - DAY, received: 0, lastReceived: 0 }]]));
    await Promise.all(
      Array.from({ length: 10 }, () => mergeContacts("hana@example.org", new Map([["lukas@example.com", { name: "", sent: 1, lastSent: NOW - 9 * DAY, received: 1, lastReceived: NOW }]]))),
    );
    expect(await loadContacts("HANA@example.org")).toEqual([{ email: "lukas@example.com", name: "Lukas", sent: 12, lastSent: NOW - DAY, received: 10, lastReceived: NOW }]);
    // Each mailbox has its own index under the webmail's prefix.
    expect(await raw.keys("*")).toEqual(["rexo:webmail:contacts:hana@example.org"]);
    expect(await loadContacts("lukas@example.com")).toEqual([]);
  });

  it("builds from Sent, Inbox and Archive, then reads only new messages", async () => {
    const recent = new Date().toISOString();
    const imap = new FakeImap([
      { path: "INBOX", messages: [msg(1, recent, { from: [{ name: "Ana Lima", address: "ana@example.net" }] }), msg(2, recent, { from: [{ address: "no-reply@shop.example" }] })] },
      { path: "Sent", specialUse: "\\Sent", messages: [msg(10, recent, { to: [{ name: "Lukas Brandt", address: "lukas@example.com" }] }), msg(11, recent, { to: [{ address: "lukas@example.com" }] })] },
      { path: "Archive", specialUse: "\\Archive", messages: [msg(5, recent, { from: [{ name: "Lukas Brandt", address: "lukas@example.com" }] })] },
      { path: "Junk", specialUse: "\\Junk", messages: [msg(3, recent, { from: [{ name: "Spam", address: "spam@bad.example" }] })] },
    ]);
    expect(await indexAge("hana@example.org")).toBeNull();
    await refreshContactIndex(imap.runner, "hana@example.org");
    expect(await indexAge("hana@example.org")).toBeLessThan(5000);

    // "l" matches Lukas (written to twice) and Ana Lima (wrote once); the person you write to comes first.
    const found = await suggestContacts("hana@example.org", "l");
    expect(found.map((s) => s.email)).toEqual(["lukas@example.com", "ana@example.net"]);
    const all = await loadContacts("hana@example.org");
    expect(all.find((c) => c.email === "lukas@example.com")).toMatchObject({ name: "Lukas Brandt", sent: 2, received: 1 });
    expect(all.map((c) => c.email).sort()).toEqual(["ana@example.net", "lukas@example.com"]);

    // A new message in Sent: the next refresh reads just that one and counts nothing twice.
    imap.folder("Sent").messages.push(msg(12, recent, { to: [{ address: "lukas@example.com" }, { name: "Mei Chen", address: "mei@example.com" }] }));
    imap.folder("Sent").uidNext = 13;
    imap.log.length = 0;
    await refreshContactIndex(imap.runner, "hana@example.org");
    const after = await loadContacts("hana@example.org");
    expect(after.find((c) => c.email === "lukas@example.com")).toMatchObject({ sent: 3, received: 1 });
    expect(after.find((c) => c.email === "mei@example.com")).toMatchObject({ name: "Mei Chen", sent: 1 });

    // Nothing new anywhere: no messages are fetched at all.
    await refreshContactIndex(imap.runner, "hana@example.org");
    expect((await loadContacts("hana@example.org")).find((c) => c.email === "lukas@example.com")!.sent).toBe(3);
  });

  it("starts again when the server renumbers a folder", async () => {
    const recent = new Date().toISOString();
    const imap = new FakeImap([
      { path: "INBOX", messages: [] },
      { path: "Sent", specialUse: "\\Sent", messages: [msg(1, recent, { to: [{ address: "a@example.org" }] })] },
    ]);
    await refreshContactIndex(imap.runner, "hana@example.org");
    imap.folder("Sent").uidValidity = BigInt(99);
    await refreshContactIndex(imap.runner, "hana@example.org");
    expect(await indexAge("hana@example.org")).toBeNull();
    await refreshContactIndex(imap.runner, "hana@example.org");
    expect((await loadContacts("hana@example.org")).map((c) => [c.email, c.sent])).toEqual([["a@example.org", 1]]);
  });

  it("runs one refresh per mailbox at a time", async () => {
    const recent = new Date().toISOString();
    const imap = new FakeImap([{ path: "INBOX", messages: [] }, { path: "Sent", specialUse: "\\Sent", messages: [msg(1, recent, { to: [{ address: "a@example.org" }] })] }]);
    await Promise.all([refreshContactIndex(imap.runner, "hana@example.org"), refreshContactIndex(imap.runner, "hana@example.org"), refreshContactIndex(imap.runner, "hana@example.org")]);
    expect((await loadContacts("hana@example.org"))[0]!.sent).toBe(1);
  });
});

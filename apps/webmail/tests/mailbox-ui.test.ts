import { describe, expect, it } from "vitest";
import { dayGroupOf, groupByDay } from "@/lib/client/day-groups";
import { searchTerms, splitMatches } from "@/lib/client/highlight";
import { isBackFromSnooze, isListFilter, isSnoozedFolder, toScheduled } from "@/lib/client/mail-types";
import { filterCommands, scoreCommand } from "@/lib/client/palette";
import { DEFAULT_PREFS, parsePrefs } from "@/lib/client/prefs";
import { scheduleProblem, sendLaterPresets, snoozePresets, whenLabel } from "@/lib/client/schedule";
import { selectRows } from "@/lib/client/selection";
import type { MessageSummary } from "@/lib/shared/types";

// Wednesday 10 December 2025, 10:30 local time.
const WED = new Date(2025, 11, 10, 10, 30);
const local = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m, d, h, min).toISOString();

describe("day groups", () => {
  it("names today, yesterday, this week, earlier this month and older months", () => {
    expect(dayGroupOf(local(2025, 11, 10, 8), WED).label).toBe("Today");
    expect(dayGroupOf(local(2025, 11, 9, 23), WED).label).toBe("Yesterday");
    expect(dayGroupOf(local(2025, 11, 8, 9), WED).label).toBe("This week");
    expect(dayGroupOf(local(2025, 11, 2), WED).label).toBe("Earlier this month");
    expect(dayGroupOf(local(2025, 10, 20), WED).label).toBe("November");
    expect(dayGroupOf(local(2024, 10, 20), WED).label).toBe("November 2024");
  });

  it("puts mail with a future date under today", () => {
    expect(dayGroupOf(local(2025, 11, 12), WED).key).toBe("today");
  });

  it("keeps order and gives consecutive items one heading", () => {
    const items = [local(2025, 11, 10, 9), local(2025, 11, 10, 7), local(2025, 11, 9), local(2025, 10, 1)];
    const groups = groupByDay(items, (x) => x, WED);
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([
      ["Today", 2],
      ["Yesterday", 1],
      ["November", 1],
    ]);
  });

  it("does not throw on a missing date", () => {
    expect(groupByDay([""], (x) => x, WED)[0]!.label).toBe("Earlier");
  });
});

describe("range select", () => {
  const order = ["a", "b", "c", "d", "e"];
  it("toggles one row and remembers it as the anchor", () => {
    const r = selectRows({ order, current: new Set(), anchor: null, target: "b", shift: false });
    expect([...r.selected]).toEqual(["b"]);
    expect(r.anchor).toBe("b");
    expect([...selectRows({ order, current: r.selected, anchor: "b", target: "b", shift: false }).selected]).toEqual([]);
  });

  it("selects every row between the anchor and a shift-clicked row, in either direction", () => {
    expect([...selectRows({ order, current: new Set(["b"]), anchor: "b", target: "d", shift: true }).selected].sort()).toEqual(["b", "c", "d"]);
    expect([...selectRows({ order, current: new Set(["d"]), anchor: "d", target: "a", shift: true }).selected].sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("clears a range when the anchor row was just unselected", () => {
    const current = new Set(["a", "b", "c", "d"]);
    current.delete("b");
    const r = selectRows({ order, current, anchor: "b", target: "d", shift: true });
    expect([...r.selected]).toEqual(["a"]);
  });

  it("falls back to a toggle when there is no anchor", () => {
    expect([...selectRows({ order, current: new Set(), anchor: null, target: "c", shift: true }).selected]).toEqual(["c"]);
  });
});

describe("snooze presets", () => {
  it("offers later today, tomorrow, this weekend and next week on a weekday morning", () => {
    const presets = snoozePresets(WED);
    expect(presets.map((p) => p.id)).toEqual(["later", "tomorrow", "weekend", "week"]);
    expect(presets[0]!.at.getHours()).toBe(14);
    expect(presets[0]!.at.getMinutes()).toBe(0);
    expect(presets[1]!.at).toEqual(new Date(2025, 11, 11, 8));
    expect(presets[2]!.at).toEqual(new Date(2025, 11, 13, 9));
    expect(presets[3]!.at).toEqual(new Date(2025, 11, 15, 8));
  });

  it("drops later today in the evening", () => {
    expect(snoozePresets(new Date(2025, 11, 10, 19)).map((p) => p.id)).not.toContain("later");
  });

  it("says next weekend at the weekend and never offers a time in the past", () => {
    const saturday = new Date(2025, 11, 13, 11);
    const presets = snoozePresets(saturday);
    expect(presets.find((p) => p.id === "weekend")?.label).toBe("Next weekend");
    for (const p of presets) expect(p.at.getTime()).toBeGreaterThan(saturday.getTime());
  });
});

describe("send later presets", () => {
  it("offers this afternoon, tomorrow morning and Monday morning", () => {
    const presets = sendLaterPresets(WED);
    expect(presets.map((p) => p.id)).toEqual(["afternoon", "tomorrow", "monday"]);
    expect(presets[2]!.at).toEqual(new Date(2025, 11, 15, 8));
  });

  it("does not offer Monday twice on a Sunday", () => {
    const presets = sendLaterPresets(new Date(2025, 11, 14, 15));
    expect(presets.map((p) => p.id)).toEqual(["tomorrow"]);
    expect(presets[0]!.at.getDay()).toBe(1);
  });

  it("checks the one-minute to one-year window", () => {
    expect(scheduleProblem(new Date(WED.getTime() + 30_000), WED)).toMatch(/minute/);
    expect(scheduleProblem(new Date(WED.getTime() + 400 * 86_400_000), WED)).toMatch(/year/);
    expect(scheduleProblem(new Date(WED.getTime() + 3_600_000), WED)).toBeNull();
    expect(scheduleProblem(new Date("nonsense"), WED)).toMatch(/date/);
  });

  it("labels times relative to today", () => {
    expect(whenLabel(new Date(2025, 11, 11, 8), WED)).toMatch(/^Tomorrow, /);
    expect(whenLabel(new Date(2025, 11, 10, 14), WED)).toMatch(/^Today, /);
  });
});

describe("command palette filter", () => {
  const commands = [
    { id: "inbox", title: "Go to Inbox", group: "Go to" },
    { id: "archive", title: "Archive", group: "Actions", keywords: ["done"] },
    { id: "snooze", title: "Snooze until tomorrow", group: "Actions", keywords: ["later", "remind"] },
    { id: "dark", title: "Use dark theme", group: "Theme", keywords: ["night"] },
    { id: "label", title: "Label as Harbour project", group: "Labels" },
  ];

  it("lists everything for an empty query, in order", () => {
    expect(filterCommands(commands, "").map((c) => c.id)).toEqual(commands.map((c) => c.id));
  });

  it("matches word starts, keywords and letters in order", () => {
    expect(filterCommands(commands, "arch").map((c) => c.id)).toEqual(["archive"]);
    expect(filterCommands(commands, "night").map((c) => c.id)).toEqual(["dark"]);
    expect(filterCommands(commands, "harb").map((c) => c.id)).toEqual(["label"]);
    expect(filterCommands(commands, "snz").map((c) => c.id)).toEqual(["snooze"]);
  });

  it("needs every word to match and ranks title starts first", () => {
    expect(filterCommands(commands, "go nothing")).toEqual([]);
    expect(scoreCommand(commands[1]!, "archive")).toBeGreaterThan(scoreCommand(commands[1]!, "done"));
  });
});

describe("search highlighting", () => {
  it("takes words and quoted phrases from the search, longest first", () => {
    expect(searchTerms({ text: 'floor "lift core" a', from: "priya" })).toEqual(["lift core", "floor", "priya"]);
  });

  it("splits text around matches without losing any of it", () => {
    const parts = splitMatches("Moving the core one bay east. Core done.", ["core"]);
    expect(parts.map((p) => p.text).join("")).toBe("Moving the core one bay east. Core done.");
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(["core", "Core"]);
  });

  it("treats search words as text, not patterns", () => {
    expect(splitMatches("a (b) c", ["(b)"]).filter((p) => p.match)).toHaveLength(1);
  });
});

describe("contract helpers", () => {
  it("accepts only known list filters", () => {
    expect(isListFilter("unread")).toBe(true);
    expect(isListFilter("labels:abcd1234")).toBe(true);
    expect(isListFilter("labels:../x")).toBe(false);
    expect(isListFilter("everything")).toBe(false);
  });

  it("reads scheduled messages in both shapes", () => {
    expect(toScheduled({ id: "a", sendAt: "2025-12-11T08:00:00.000Z", subject: "Hi", to: ["x@example.org"] })).toEqual({ id: "a", sendAt: Date.parse("2025-12-11T08:00:00.000Z"), subject: "Hi", to: ["x@example.org"] });
    expect(toScheduled({ id: "b", state: "scheduled", sendAt: 5, subject: "", to: "a@example.org, b@example.org" })?.to).toEqual(["a@example.org", "b@example.org"]);
    expect(toScheduled({ id: "c", state: "sent", sendAt: 5 })).toBeNull();
  });

  it("recognises the Snoozed folder and mail back from snooze", () => {
    expect(isSnoozedFolder({ name: "Snoozed", path: "Snoozed", owner: null, parentPath: "", role: null })).toBe(true);
    expect(isSnoozedFolder({ name: "Snoozed", path: "Shared/x/Snoozed", owner: "x", parentPath: "Shared/x", role: null })).toBe(false);
    expect(isBackFromSnooze({ keywords: ["$RexoSnoozed"] } as unknown as MessageSummary)).toBe(true);
    expect(isBackFromSnooze({} as MessageSummary)).toBe(false);
  });

  it("reads stored layout prefs and ignores bad values", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("{oops")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs(JSON.stringify({ readingPane: "bottom", listWidth: 9999, tipsDismissed: true }))).toMatchObject({ readingPane: "bottom", listWidth: 640, tipsDismissed: true });
  });
});

describe("search syntax chips", () => {
  it("reads fields, phrases, negation and plain words", async () => {
    const { parseSearch, formatSearch, termLabel } = await import("@/lib/client/search-syntax");
    const terms = parseSearch('from:priya "lift core" -invoice has:attachment weird:thing');
    expect(terms).toEqual([
      { field: "from", value: "priya", negated: false },
      { field: "phrase", value: "lift core", negated: false },
      { field: "text", value: "invoice", negated: true },
      { field: "has", value: "attachment", negated: false },
      { field: "text", value: "weird:thing", negated: false },
    ]);
    expect(formatSearch(terms.filter((t) => t.field !== "has"))).toBe('from:priya "lift core" -invoice weird:thing');
    expect(termLabel(terms[3]!)).toBe("Has attachment");
    expect(termLabel(terms[2]!)).toBe("Without invoice");
  });
});

describe("notifications", () => {
  it("knows quiet hours, including ones past midnight", async () => {
    const { inQuietHours } = await import("@/lib/client/notify");
    expect(inQuietHours({ quietStart: "22:00", quietEnd: "07:00" }, new Date(2025, 0, 1, 23, 30))).toBe(true);
    expect(inQuietHours({ quietStart: "22:00", quietEnd: "07:00" }, new Date(2025, 0, 1, 6, 59))).toBe(true);
    expect(inQuietHours({ quietStart: "22:00", quietEnd: "07:00" }, new Date(2025, 0, 1, 12))).toBe(false);
    expect(inQuietHours({ quietStart: "", quietEnd: "" }, new Date())).toBe(false);
  });

  it("notifies VIPs only in VIP mode, and never for newsletters", async () => {
    const { messagesToNotify } = await import("@/lib/client/notify");
    const m = (address: string, extra: Partial<MessageSummary> = {}) => ({ from: [{ name: "", address }], flags: { seen: false, flagged: false }, ...extra }) as unknown as MessageSummary;
    const list = [m("a@example.org"), m("boss@example.com"), m("news@example.com", { isNewsletter: true })];
    expect(messagesToNotify(list, { mode: "all", vips: [], quietStart: "", quietEnd: "" })).toHaveLength(2);
    expect(messagesToNotify(list, { mode: "vips", vips: ["@example.com"], quietStart: "", quietEnd: "" }).map((x) => x.from[0]!.address)).toEqual(["boss@example.com"]);
    expect(messagesToNotify(list, { mode: "off", vips: [], quietStart: "", quietEnd: "" })).toEqual([]);
  });
});

describe("account looks", () => {
  it("gives 20 accounts 20 different colour and ring pairs, the same each time", async () => {
    const { accountLooks } = await import("@/lib/client/mail-types");
    const addresses = Array.from({ length: 20 }, (_v, i) => `person${i}@example.org`);
    const looks = accountLooks(addresses);
    expect(new Set([...looks.values()].map((l) => JSON.stringify(l))).size).toBe(20);
    expect(accountLooks(addresses).get("person3@example.org")).toEqual(looks.get("person3@example.org"));
    expect(accountLooks(["Person3@Example.org"]).get("Person3@Example.org")).toEqual(accountLooks(["person3@example.org"]).get("person3@example.org"));
  });
});

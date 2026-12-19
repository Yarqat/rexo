import { describe, expect, it } from "vitest";
import type { RoleGrant, SearchHit } from "../api";
import { visibleNav } from "../nav";
import {
  actionItems,
  buildGroups,
  docsSearchUrl,
  flatten,
  helpItems,
  optionDomId,
  pageItems,
  recordGroups,
  recordHref,
  resolveRecent,
  resultsAnnouncement,
  toStoredRecent,
} from "./items";
import { clampActive, paletteKey } from "./keys";
import { highlightParts, matchFields, matchText, rankItems } from "./match";
import { loadRecent, MAX_RECENT, pushRecent, recentStorageKey, saveRecent, type StoredRecent } from "./recent";
import { hasModifier, isEditableTarget, isMacPlatform, isPaletteShortcut, isSlashShortcut, modifierLabel, shortcutLabel } from "./shortcut";

const OWNER: RoleGrant[] = [{ role: "owner", organizationId: null, domainId: null }];
const ORG_ADMIN: RoleGrant[] = [{ role: "org_admin", organizationId: "org-a", domainId: null }];
const DOMAIN_ADMIN: RoleGrant[] = [{ role: "domain_admin", organizationId: "org-a", domainId: "dom-a" }];
const CAMPAIGNS: RoleGrant[] = [{ role: "campaign_manager", organizationId: "org-a", domainId: null }];

const key = (k: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing: boolean }> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});

function hit(partial: Partial<SearchHit> & Pick<SearchHit, "type" | "title">): SearchHit {
  return { id: "id-1", subtitle: "", status: null, organizationId: null, organizationName: null, parentId: null, ...partial };
}

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

describe("shortcut labels", () => {
  it("detects a Mac from userAgentData, then platform, then the user agent", () => {
    expect(isMacPlatform({ userAgentData: { platform: "macOS" } })).toBe(true);
    expect(isMacPlatform({ userAgentData: { platform: "Windows" }, platform: "MacIntel" })).toBe(false);
    expect(isMacPlatform({ platform: "MacIntel" })).toBe(true);
    expect(isMacPlatform({ platform: "iPhone" })).toBe(true);
    expect(isMacPlatform({ platform: "Win32" })).toBe(false);
    expect(isMacPlatform({ platform: "Linux x86_64" })).toBe(false);
    expect(isMacPlatform({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBe(false);
    expect(isMacPlatform(undefined)).toBe(false);
  });

  it("shows ⌘K on a Mac and Ctrl K elsewhere", () => {
    expect(shortcutLabel(true)).toEqual({ text: "⌘K", spoken: "Command K", ariaKeys: "Meta+K" });
    expect(shortcutLabel(false)).toEqual({ text: "Ctrl K", spoken: "Control K", ariaKeys: "Control+K" });
    expect(modifierLabel(true)).toBe("⌘");
    expect(modifierLabel(false)).toBe("Ctrl");
  });
});

describe("keyboard shortcut", () => {
  it("is Command-K on a Mac and Control-K elsewhere", () => {
    expect(isPaletteShortcut(key("k", { metaKey: true }), true)).toBe(true);
    expect(isPaletteShortcut(key("K", { metaKey: true }), true)).toBe(true);
    expect(isPaletteShortcut(key("k", { ctrlKey: true }), true)).toBe(false);
    expect(isPaletteShortcut(key("k", { ctrlKey: true }), false)).toBe(true);
    expect(isPaletteShortcut(key("k", { metaKey: true }), false)).toBe(false);
    expect(isPaletteShortcut(key("k"), false)).toBe(false);
    expect(isPaletteShortcut(key("k", { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isPaletteShortcut(key("k", { ctrlKey: true, isComposing: true }), false)).toBe(false);
    expect(isPaletteShortcut(key("j", { ctrlKey: true }), false)).toBe(false);
  });

  it("opens with / only outside a field", () => {
    expect(isSlashShortcut(key("/"), { tagName: "BODY" } as unknown as EventTarget)).toBe(true);
    expect(isSlashShortcut(key("/"), { tagName: "BUTTON" } as unknown as EventTarget)).toBe(true);
    expect(isSlashShortcut(key("/"), { tagName: "INPUT", type: "text" } as unknown as EventTarget)).toBe(false);
    expect(isSlashShortcut(key("/"), { tagName: "INPUT", type: "checkbox" } as unknown as EventTarget)).toBe(true);
    expect(isSlashShortcut(key("/"), { tagName: "TEXTAREA" } as unknown as EventTarget)).toBe(false);
    expect(isSlashShortcut(key("/"), { tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(false);
    expect(isSlashShortcut(key("/", { ctrlKey: true }), null)).toBe(false);
    expect(isEditableTarget({ tagName: "SELECT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget(null)).toBe(false);
  });

  it("knows the new-tab modifier per platform", () => {
    expect(hasModifier({ metaKey: true, ctrlKey: false }, true)).toBe(true);
    expect(hasModifier({ metaKey: false, ctrlKey: true }, true)).toBe(false);
    expect(hasModifier({ metaKey: false, ctrlKey: true }, false)).toBe(true);
  });
});

describe("keys inside the window", () => {
  it("moves with the arrows and wraps around", () => {
    expect(paletteKey(key("ArrowDown"), 0, 3, false)).toEqual({ type: "move", to: 1 });
    expect(paletteKey(key("ArrowDown"), 2, 3, false)).toEqual({ type: "move", to: 0 });
    expect(paletteKey(key("ArrowUp"), 0, 3, false)).toEqual({ type: "move", to: 2 });
    expect(paletteKey(key("ArrowUp"), -1, 3, false)).toEqual({ type: "move", to: 2 });
    expect(paletteKey(key("ArrowDown"), -1, 3, false)).toEqual({ type: "move", to: 0 });
    expect(paletteKey(key("ArrowDown"), 0, 0, false)).toBeNull();
    expect(paletteKey(key("PageDown"), 1, 20, false)).toEqual({ type: "move", to: 6 });
    expect(paletteKey(key("PageUp"), 3, 20, false)).toEqual({ type: "move", to: 0 });
  });

  it("supports Control-N and Control-P on a Mac only", () => {
    expect(paletteKey(key("n", { ctrlKey: true }), 0, 3, true)).toEqual({ type: "move", to: 1 });
    expect(paletteKey(key("p", { ctrlKey: true }), 0, 3, true)).toEqual({ type: "move", to: 2 });
    expect(paletteKey(key("n", { ctrlKey: true }), 0, 3, false)).toBeNull();
  });

  it("opens with Enter, in a new tab with Command or Control", () => {
    expect(paletteKey(key("Enter"), 1, 3, true)).toEqual({ type: "open", newTab: false });
    expect(paletteKey(key("Enter", { metaKey: true }), 1, 3, true)).toEqual({ type: "open", newTab: true });
    expect(paletteKey(key("Enter", { ctrlKey: true }), 1, 3, false)).toEqual({ type: "open", newTab: true });
    expect(paletteKey(key("Enter", { ctrlKey: true }), 1, 3, true)).toEqual({ type: "open", newTab: false });
    expect(paletteKey(key("Enter"), 0, 0, false)).toBeNull();
    expect(paletteKey(key("Enter", { isComposing: true }), 0, 3, false)).toBeNull();
  });

  it("closes with Escape and keeps focus on Tab", () => {
    expect(paletteKey(key("Escape"), 0, 3, false)).toEqual({ type: "close" });
    expect(paletteKey(key("Tab"), 0, 3, false)).toEqual({ type: "stay" });
    expect(paletteKey(key("Tab", { shiftKey: true }), 0, 3, false)).toEqual({ type: "stay" });
    expect(paletteKey(key("a"), 0, 3, false)).toBeNull();
  });

  it("keeps the highlight on an existing result", () => {
    expect(clampActive(5, 3)).toBe(2);
    expect(clampActive(-1, 3)).toBe(0);
    expect(clampActive(2, 0)).toBe(-1);
  });
});

describe("matching", () => {
  it("prefers starts-with, then word starts, then anywhere, then loose letters", () => {
    const start = matchText("Mailboxes", "mail")!.score;
    const word = matchText("Shared mailboxes", "mail")!.score;
    const inside = matchText("Webmail", "mail")!.score;
    const loose = matchText("Message trace", "mstr")?.score ?? -1;
    expect(start).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(inside);
    expect(inside).toBeGreaterThan(loose);
    expect(loose).toBeGreaterThan(0);
  });

  it("needs every word and ignores case", () => {
    expect(matchText("Audit log", "LOG audit")).not.toBeNull();
    expect(matchText("Audit log", "audit zzz")).toBeNull();
    expect(matchText("Domains", "xq")).toBeNull();
  });

  it("does not match letters scattered all over", () => {
    expect(matchText("Organisations", "ons")).not.toBeNull();
    expect(matchText("Account security", "aciy")).toBeNull();
  });

  it("highlights the matched part of the title only", () => {
    expect(matchFields(["Mailboxes", "Mail"], "box")?.ranges).toEqual([[4, 7]]);
    expect(matchFields(["Overview", "home dashboard"], "dash")?.ranges).toEqual([]);
    expect(highlightParts("Mailboxes", [[4, 7]])).toEqual([
      { text: "Mail", hit: false },
      { text: "box", hit: true },
      { text: "es", hit: false },
    ]);
    expect(highlightParts("abc", [])).toEqual([{ text: "abc", hit: false }]);
  });

  it("ranks items best first and keeps order for an empty query", () => {
    const items = ["Shared mailboxes", "Webmail", "Mailboxes"];
    expect(rankItems(items, "mail", (s) => [s]).map((r) => r.item)).toEqual(["Mailboxes", "Shared mailboxes", "Webmail"]);
    expect(rankItems(items, "  ", (s) => [s]).map((r) => r.item)).toEqual(items);
  });
});

describe("pages and actions", () => {
  it("lists exactly the pages the menu shows each role", () => {
    for (const roles of [OWNER, ORG_ADMIN, DOMAIN_ADMIN, CAMPAIGNS]) {
      const menu = visibleNav(roles).flatMap((s) => s.items.map((i) => i.href));
      expect(pageItems(roles).map((p) => p.href)).toEqual(menu);
    }
    expect(pageItems(CAMPAIGNS).every((p) => p.href?.startsWith("/campaigns") || p.href === "/account")).toBe(true);
    expect(pageItems(DOMAIN_ADMIN).some((p) => p.href === "/organizations")).toBe(false);
  });

  it("offers only the actions a role may use", () => {
    const keys = (roles: RoleGrant[]) => actionItems(roles, false).map((a) => a.key.replace("action:", ""));
    expect(keys(OWNER)).toEqual(["new-domain", "new-mailbox", "new-alias", "check-updates", "theme", "webmail", "copy-hostname", "sign-out"]);
    expect(keys(ORG_ADMIN)).toEqual(["new-domain", "new-mailbox", "new-alias", "theme", "webmail", "copy-hostname", "sign-out"]);
    expect(keys(DOMAIN_ADMIN)).toEqual(["new-mailbox", "new-alias", "theme", "webmail", "copy-hostname", "sign-out"]);
    expect(keys(CAMPAIGNS)).toEqual(["theme", "webmail", "sign-out"]);
    expect(actionItems(OWNER, true).find((a) => a.action === "theme")?.label).toBe("Switch to light theme");
    expect(actionItems(OWNER, false).find((a) => a.action === "theme")?.label).toBe("Switch to dark theme");
  });

  it("points help at the documentation", () => {
    expect(docsSearchUrl("")).toBe("https://rexo.email/docs");
    expect(docsSearchUrl(" dkim key ")).toBe("https://rexo.email/docs?q=dkim%20key");
    const [docs, troubleshooting] = helpItems("dkim");
    expect(docs.label).toBe("Search the docs for “dkim”");
    expect(troubleshooting.external).toBe("https://rexo.email/docs/troubleshooting");
  });
});

describe("records", () => {
  it("opens each kind on its own page", () => {
    expect(recordHref({ type: "domain", id: "d1", title: "example.org" })).toBe("/domains/d1");
    expect(recordHref({ type: "mailbox", id: "m1", title: "ann@example.org" })).toBe("/mailboxes?q=ann%40example.org&open=m1");
    expect(recordHref({ type: "alias", id: "a1", title: "sales@example.org" })).toBe("/aliases?q=sales%40example.org");
    expect(recordHref({ type: "person", id: "p1", title: "x@agency.example" })).toBe("/campaigns/people?q=x%40agency.example");
    expect(recordHref({ type: "subscriber", id: "s1", title: "r@example.net" })).toBe("/campaigns/subscribers/s1");
    expect(recordHref({ type: "workflow", id: "w1", title: "Welcome" })).toBe("/campaigns/workflows/w1");
  });

  it("groups by kind in the API's order and adds the organisation when there are several", () => {
    const hits = [
      hit({ type: "mailbox", id: "m1", title: "ann@example.org", subtitle: "Ann", organizationName: "Alpha" }),
      hit({ type: "mailbox", id: "m2", title: "bob@example.org", organizationName: "Alpha" }),
      hit({ type: "campaign", id: "c1", title: "Spring sale", subtitle: "Big news", status: "Draft", organizationName: "Alpha" }),
    ];
    const groups = recordGroups(hits, "ann", true);
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([
      ["Mailboxes", 2],
      ["Campaigns", 1],
    ]);
    expect(groups[0].items[0]).toMatchObject({ label: "ann@example.org", detail: "Ann · Alpha", ranges: [[0, 3]] });
    expect(groups[1].items[0]).toMatchObject({ detail: "Big news · Alpha", status: "Draft" });
    expect(recordGroups(hits, "ann", false)[0].items[0].detail).toBe("Ann");
  });
});

describe("grouping", () => {
  const pages = pageItems(OWNER);
  const actions = actionItems(OWNER, false);

  it("shows recent items, pages, actions and help with no query", () => {
    const recent = resolveRecent([toStoredRecent(pages[1])], [...pages, ...actions]);
    const groups = buildGroups({ query: "", pages, actions, records: null, recent, showOrganization: false });
    expect(groups.map((g) => g.label)).toEqual(["Recent", "Pages", "Actions", "Help"]);
    expect(buildGroups({ query: "", pages, actions, records: null, recent: [], showOrganization: false })[0].label).toBe("Pages");
  });

  it("groups matches by kind with a query, pages first and help last", () => {
    const groups = buildGroups({
      query: "mail",
      pages,
      actions,
      records: [hit({ type: "mailbox", title: "mail@example.org" })],
      recent: [],
      showOrganization: false,
    });
    expect(groups.map((g) => g.label)).toEqual(["Pages", "Mailboxes", "Actions", "Help"]);
    expect(groups[0].items.length).toBeLessThanOrEqual(6);
    expect(groups[0].items[0].label).toBe("Mailboxes");
    expect(groups.at(-1)?.items[0].label).toBe("Search the docs for “mail”");
  });

  it("gives every result a unique, valid DOM id", () => {
    const groups = buildGroups({ query: "", pages, actions, records: null, recent: resolveRecent([toStoredRecent(pages[0])], pages), showOrganization: false });
    const ids = flatten(groups).map((f) => f.optionId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[A-Za-z0-9_-]+$/.test(id))).toBe(true);
    expect(optionDomId("records:mailbox", "record:mailbox:1")).toBe("palette-records-mailbox-record-mailbox-1");
  });

  it("announces the number of results", () => {
    expect(resultsAnnouncement(0, true)).toBe("Searching…");
    expect(resultsAnnouncement(0, false)).toBe("No results.");
    expect(resultsAnnouncement(1, false)).toBe("1 result.");
    expect(resultsAnnouncement(7, true)).toBe("7 results, still searching.");
  });
});

describe("recent items", () => {
  const entry = (n: number): StoredRecent => ({ key: `record:mailbox:${n}`, kind: "record", label: `m${n}@example.org`, detail: "", status: null, iconKey: "mailbox" });

  it("keeps the last 8, newest first, without repeats", () => {
    let list: StoredRecent[] = [];
    for (let i = 0; i < 10; i++) list = pushRecent(list, entry(i));
    expect(list).toHaveLength(MAX_RECENT);
    expect(list[0].key).toBe("record:mailbox:9");
    list = pushRecent(list, entry(5));
    expect(list[0].key).toBe("record:mailbox:5");
    expect(list.filter((e) => e.key === "record:mailbox:5")).toHaveLength(1);
  });

  it("is stored per administrator and survives bad data", () => {
    const store = new MemoryStorage();
    saveRecent(store, "admin-1", [entry(1)]);
    expect(loadRecent(store, "admin-1")).toEqual([entry(1)]);
    expect(loadRecent(store, "admin-2")).toEqual([]);
    store.setItem(recentStorageKey("admin-3"), "not json");
    expect(loadRecent(store, "admin-3")).toEqual([]);
    store.setItem(recentStorageKey("admin-4"), JSON.stringify([{ key: 1 }, entry(2)]));
    expect(loadRecent(store, "admin-4")).toEqual([entry(2)]);
    expect(loadRecent(null, "admin-1")).toEqual([]);
  });

  it("drops pages and actions the role can no longer use, and rebuilds record links", () => {
    const ownerPages = pageItems(OWNER);
    const services = ownerPages.find((p) => p.key === "page:services")!;
    const stored = [toStoredRecent(services), entry(7)];
    const forOrgAdmin = resolveRecent(stored, [...pageItems(ORG_ADMIN), ...actionItems(ORG_ADMIN, false)]);
    expect(forOrgAdmin.map((i) => i.key)).toEqual(["record:mailbox:7"]);
    expect(forOrgAdmin[0].href).toBe("/mailboxes?q=m7%40example.org&open=7");
    expect(resolveRecent([{ ...entry(1), key: "record:nonsense:1" }], [])).toEqual([]);
  });
});

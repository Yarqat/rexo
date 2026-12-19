/**
 * Everything the search window can show: pages from the menu, records from
 * the API, quick actions and help, and how they are grouped. Pure functions;
 * the window (components/palette/palette.tsx) only renders and runs them.
 */

import {
  AtSign,
  BookOpen,
  Building2,
  CircleArrowUp,
  Contact,
  Copy,
  FileText,
  Globe,
  Inbox,
  LifeBuoy,
  ListChecks,
  LogOut,
  Mails,
  Megaphone,
  MoonStar,
  Plus,
  Rocket,
  Search,
  SquareArrowOutUpRight,
  UserRound,
  UserRoundCheck,
  UsersRound,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { RoleGrant, SearchHit, SearchHitType } from "../api";
import { visibleNav } from "../nav";
import { can, isOwner } from "../permissions";
import { rankItems, type Ranges } from "./match";
import type { StoredRecent } from "./recent";

export const DOCS_URL = "https://rexo.email/docs";
export const TROUBLESHOOTING_URL = "https://rexo.email/docs/troubleshooting";
/** Webmail lives at the root of the same host, outside the panel's /admin path. */
export const WEBMAIL_URL = "/";
/** The panel's base path (next.config.ts), for links opened in a new tab. */
export const PANEL_BASE = "/admin";
/** Most pages shown for a query; the menu has many. */
export const MAX_PAGES = 6;

export type ActionId = "theme" | "copy-hostname" | "check-updates" | "sign-out";
export type Tone = "brand" | "sky" | "violet" | "mint";

export interface PaletteItem {
  /** Unique within a group: "page:domains", "record:mailbox:<id>", "action:new-domain". */
  key: string;
  kind: "page" | "record" | "action" | "help";
  label: string;
  /** Second line: organisation, display name, section. May be empty. */
  detail: string;
  status: string | null;
  icon: LucideIcon;
  tone: Tone;
  /** For recent items: the page id, record type or action id. */
  iconKey: string;
  /** A path inside the panel. */
  href?: string;
  /** Opened in a new tab: webmail or the documentation. */
  external?: string;
  /** Something done in place. */
  action?: ActionId;
  /** Extra words that find it, never shown. */
  keywords?: string[];
  /** Highlighted parts of the label. */
  ranges?: Ranges;
}

export interface PaletteGroup {
  id: string;
  label: string;
  items: PaletteItem[];
}

/* Records */

const RECORD: Record<SearchHitType, { label: string; icon: LucideIcon; tone: Tone }> = {
  domain: { label: "Domains", icon: Globe, tone: "brand" },
  mailbox: { label: "Mailboxes", icon: Inbox, tone: "violet" },
  shared_mailbox: { label: "Shared mailboxes", icon: Mails, tone: "violet" },
  alias: { label: "Aliases", icon: AtSign, tone: "sky" },
  group: { label: "Groups", icon: UsersRound, tone: "sky" },
  organization: { label: "Organisations", icon: Building2, tone: "brand" },
  admin: { label: "Administrators", icon: UserRound, tone: "mint" },
  person: { label: "Campaign people", icon: UserRoundCheck, tone: "mint" },
  campaign: { label: "Campaigns", icon: Megaphone, tone: "brand" },
  campaign_list: { label: "Lists", icon: ListChecks, tone: "sky" },
  workflow: { label: "Workflows", icon: Workflow, tone: "violet" },
  template: { label: "Templates", icon: FileText, tone: "mint" },
  sending_domain: { label: "Sending domains", icon: Rocket, tone: "brand" },
  subscriber: { label: "Subscribers", icon: Contact, tone: "sky" },
};

export function recordGroupLabel(type: SearchHitType): string {
  return RECORD[type].label;
}

/** Where a record opens. Lists without a page per item open filtered to it (?q=). */
export function recordHref(hit: Pick<SearchHit, "type" | "id" | "title">): string {
  const id = encodeURIComponent(hit.id);
  const q = encodeURIComponent(hit.title);
  switch (hit.type) {
    case "domain":
      return `/domains/${id}`;
    case "mailbox":
      return `/mailboxes?q=${q}&open=${id}`;
    case "shared_mailbox":
      return `/shared-mailboxes/${id}`;
    case "alias":
      return `/aliases?q=${q}`;
    case "group":
      return `/groups/${id}`;
    case "organization":
      return `/organizations/${id}`;
    case "admin":
      return `/admins?q=${q}`;
    case "person":
      return `/campaigns/people?q=${q}`;
    case "campaign":
      return `/campaigns/mailings/${id}`;
    case "campaign_list":
      return `/campaigns/lists/${id}`;
    case "workflow":
      return `/campaigns/workflows/${id}`;
    case "template":
      return `/campaigns/templates?q=${q}`;
    case "sending_domain":
      return `/campaigns/sending-domains/${id}`;
    case "subscriber":
      return `/campaigns/subscribers/${id}`;
  }
}

/** The second line of a record: its own detail, then the organisation when the person sees several. */
export function recordDetail(hit: SearchHit, showOrganization: boolean): string {
  return [hit.subtitle, showOrganization && hit.type !== "organization" ? hit.organizationName : null].filter(Boolean).join(" · ");
}

export function recordItem(hit: SearchHit, showOrganization: boolean, ranges: Ranges = []): PaletteItem {
  const look = RECORD[hit.type];
  return {
    key: `record:${hit.type}:${hit.id}`,
    kind: "record",
    label: hit.title,
    detail: recordDetail(hit, showOrganization),
    status: hit.status,
    icon: look.icon,
    tone: look.tone,
    iconKey: hit.type,
    href: recordHref(hit),
    ranges,
  };
}

/** Records grouped by type, in the API's order, with the query highlighted. */
export function recordGroups(hits: SearchHit[], query: string, showOrganization: boolean): PaletteGroup[] {
  const groups: PaletteGroup[] = [];
  for (const hit of hits) {
    let group = groups.find((g) => g.id === `records:${hit.type}`);
    if (!group) {
      group = { id: `records:${hit.type}`, label: RECORD[hit.type].label, items: [] };
      groups.push(group);
    }
    const ranges = rankItems([hit.title], query, (t) => [t])[0]?.ranges ?? [];
    group.items.push(recordItem(hit, showOrganization, ranges));
  }
  return groups;
}

/* Pages */

/** Other words people use for a page. */
const PAGE_KEYWORDS: Record<string, string[]> = {
  overview: ["home", "dashboard", "start"],
  domains: ["dns", "dkim", "spf", "dmarc", "mx"],
  mailboxes: ["users", "accounts", "inbox", "email address", "quota"],
  aliases: ["forward", "forwarding", "redirect", "catch-all"],
  "shared-mailboxes": ["support", "team inbox", "delegate"],
  groups: ["distribution list", "team"],
  delivery: ["trace", "logs", "sent", "bounced", "message"],
  "held-mail": ["quarantine", "spam", "virus"],
  migrations: ["import", "imap", "move", "gmail", "outlook"],
  organizations: ["tenants", "companies", "customers"],
  queue: ["postfix", "deferred", "stuck"],
  services: ["health", "status", "running"],
  relay: ["smarthost", "smtp relay"],
  backups: ["restore", "s3", "copy"],
  updates: ["version", "upgrade", "release"],
  admins: ["users", "roles", "permissions", "people"],
  tokens: ["api", "keys", "automation"],
  audit: ["log", "history", "who changed"],
  webhooks: ["events", "notify", "callback"],
  sso: ["oidc", "ldap", "login", "identity"],
  account: ["password", "two-step", "2fa", "mfa", "passkey", "security", "profile"],
  campaigns: ["newsletter", "mailing", "marketing", "bulk"],
  "campaign-lists": ["subscribers", "contacts", "audience"],
  "campaign-workflows": ["automation", "sequence", "drip"],
  "campaign-suppressions": ["unsubscribed", "blocked", "bounces"],
  "campaign-verification": ["verify", "check addresses"],
  "campaign-people": ["campaign access", "agency"],
};

/**
 * Every page the menu shows these roles, exactly as the menu filters them.
 * While marketing is off (`campaignsOn` false) no campaign page is offered.
 */
export function pageItems(roles: RoleGrant[], campaignsOn = true): PaletteItem[] {
  return visibleNav(roles, { campaignsOn }).flatMap((section) =>
    section.items.map<PaletteItem>((item) => ({
      key: `page:${item.id}`,
      kind: "page",
      label: item.label,
      detail: section.label,
      status: null,
      icon: item.icon,
      tone: "brand",
      iconKey: item.id,
      href: item.href,
      keywords: [section.label, ...(PAGE_KEYWORDS[item.id] ?? [])],
    })),
  );
}

/* Actions */

/** Quick actions this person may use. `dark` says which theme is showing, for the label. */
export function actionItems(roles: RoleGrant[], dark: boolean): PaletteItem[] {
  const items: PaletteItem[] = [];
  const add = (item: Omit<PaletteItem, "kind" | "status" | "detail" | "tone"> & { detail?: string; tone?: Tone }) =>
    items.push({ kind: "action", status: null, detail: "", tone: "brand", ...item });

  if (can(roles, "domains.manage")) {
    add({ key: "action:new-domain", iconKey: "new-domain", label: "New domain", icon: Plus, href: "/domains/new", keywords: ["add domain", "create"] });
  }
  if (can(roles, "mail")) {
    add({ key: "action:new-mailbox", iconKey: "new-mailbox", label: "New mailbox", icon: Plus, href: "/mailboxes?new=1", keywords: ["add mailbox", "create", "user"] });
    add({ key: "action:new-alias", iconKey: "new-alias", label: "New alias", icon: Plus, href: "/aliases?new=1", keywords: ["add alias", "create", "forward"] });
  }
  if (isOwner(roles)) {
    add({ key: "action:check-updates", iconKey: "check-updates", label: "Check for updates", icon: CircleArrowUp, action: "check-updates", keywords: ["version", "upgrade"] });
  }
  add({
    key: "action:theme",
    iconKey: "theme",
    label: dark ? "Switch to light theme" : "Switch to dark theme",
    icon: MoonStar,
    action: "theme",
    keywords: ["toggle theme", "dark mode", "light mode", "appearance"],
  });
  add({ key: "action:webmail", iconKey: "webmail", label: "Open webmail", detail: "Opens in a new tab", icon: SquareArrowOutUpRight, external: WEBMAIL_URL, keywords: ["mail", "inbox", "read"] });
  if (can(roles, "mail")) {
    add({ key: "action:copy-hostname", iconKey: "copy-hostname", label: "Copy the server hostname", detail: "For IMAP and SMTP settings in mail apps", icon: Copy, action: "copy-hostname", keywords: ["imap", "smtp", "host name", "server name"] });
  }
  add({ key: "action:sign-out", iconKey: "sign-out", label: "Sign out", icon: LogOut, action: "sign-out", keywords: ["log out", "leave"] });
  return items;
}

/* Help */

export function docsSearchUrl(query: string): string {
  const q = query.trim();
  return q ? `${DOCS_URL}?q=${encodeURIComponent(q)}` : DOCS_URL;
}

export function helpItems(query: string): PaletteItem[] {
  const q = query.trim();
  return [
    {
      key: "help:docs",
      kind: "help",
      label: q ? `Search the docs for “${q}”` : "Open the documentation",
      detail: "rexo.email/docs, in a new tab",
      status: null,
      icon: q ? Search : BookOpen,
      tone: "sky",
      iconKey: "docs",
      external: docsSearchUrl(q),
    },
    {
      key: "help:troubleshooting",
      kind: "help",
      label: "Troubleshooting",
      detail: "Fixes for common problems, in a new tab",
      status: null,
      icon: LifeBuoy,
      tone: "sky",
      iconKey: "troubleshooting",
      external: TROUBLESHOOTING_URL,
      keywords: ["help", "problem", "fix", "not working", "error"],
    },
  ];
}

/* Recent */

export function toStoredRecent(item: PaletteItem): StoredRecent {
  return { key: item.key, kind: item.kind, label: item.label, detail: item.detail, status: item.status, iconKey: item.iconKey };
}

/**
 * Turns stored recent items back into results. Pages, actions and help come
 * from the current lists, so anything this person may no longer use is
 * dropped; a record's address is rebuilt from its type and id.
 */
export function resolveRecent(stored: StoredRecent[], current: PaletteItem[]): PaletteItem[] {
  const out: PaletteItem[] = [];
  for (const entry of stored) {
    if (entry.kind === "record") {
      const match = /^record:([a-z_]+):(.+)$/.exec(entry.key);
      const type = match?.[1] as SearchHitType | undefined;
      const id = match?.[2];
      if (!type || !id || !(type in RECORD)) continue;
      const look = RECORD[type];
      out.push({
        key: entry.key,
        kind: "record",
        label: entry.label,
        detail: entry.detail,
        status: entry.status,
        icon: look.icon,
        tone: look.tone,
        iconKey: type,
        href: recordHref({ type, id, title: entry.label }),
      });
      continue;
    }
    const live = current.find((item) => item.key === entry.key);
    if (live) out.push(live);
  }
  return out;
}

/* Grouping */

export interface GroupInput {
  query: string;
  pages: PaletteItem[];
  actions: PaletteItem[];
  /** Records from the API for this query; null while none have arrived. */
  records: SearchHit[] | null;
  recent: PaletteItem[];
  showOrganization: boolean;
}

const searchable = (item: PaletteItem) => [item.label, item.detail, ...(item.keywords ?? [])];

/** What the window lists: recent items, pages, actions and help with no query; matches grouped by kind with one. */
export function buildGroups(input: GroupInput): PaletteGroup[] {
  const query = input.query.trim();
  const groups: PaletteGroup[] = [];
  if (!query) {
    if (input.recent.length) groups.push({ id: "recent", label: "Recent", items: input.recent });
    groups.push({ id: "pages", label: "Pages", items: input.pages });
    groups.push({ id: "actions", label: "Actions", items: input.actions });
    groups.push({ id: "help", label: "Help", items: helpItems("") });
    return groups.filter((g) => g.items.length > 0);
  }

  const withRanges = (entry: { item: PaletteItem; ranges: Ranges }) => ({ ...entry.item, ranges: entry.ranges });
  const pages = rankItems(input.pages, query, searchable).slice(0, MAX_PAGES).map(withRanges);
  if (pages.length) groups.push({ id: "pages", label: "Pages", items: pages });
  groups.push(...recordGroups(input.records ?? [], query, input.showOrganization));
  const actions = rankItems(input.actions, query, searchable).map(withRanges);
  if (actions.length) groups.push({ id: "actions", label: "Actions", items: actions });
  const [docs, troubleshooting] = helpItems(query);
  const help = [docs, ...(rankItems([troubleshooting], query, searchable).length ? [troubleshooting] : [])].filter(
    (item): item is PaletteItem => Boolean(item),
  );
  groups.push({ id: "help", label: "Help", items: help });
  return groups;
}

/** The groups' items in order, as the arrow keys walk them. */
export function flatten(groups: PaletteGroup[]): Array<{ group: PaletteGroup; item: PaletteItem; optionId: string }> {
  return groups.flatMap((group) => group.items.map((item) => ({ group, item, optionId: optionDomId(group.id, item.key) })));
}

/** A DOM id for one result, safe in aria-activedescendant. */
export function optionDomId(groupId: string, key: string): string {
  return `palette-${`${groupId}-${key}`.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

/** How many results, said politely to screen readers. */
export function resultsAnnouncement(count: number, searching: boolean): string {
  if (searching && count === 0) return "Searching…";
  if (count === 0) return "No results.";
  return `${count} result${count === 1 ? "" : "s"}${searching ? ", still searching" : ""}.`;
}

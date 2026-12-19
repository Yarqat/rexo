/**
 * The admin panel's menu: sections, and the pages in each. To add a page,
 * add an item to the right section (at the end, unless the order matters to
 * the person using it). An item with `requires` appears only to roles that
 * hold that capability (see permissions.ts); the API still checks every
 * request itself.
 */

import {
  ArchiveRestore,
  AtSign,
  FingerprintPattern,
  // campaigns
  BadgeCheck,
  Ban,
  ChartColumn,
  FileText,
  ListChecks,
  Megaphone,
  Rocket,
  Settings2,
  UserRoundCheck,
  Workflow,
  Building2,
  CircleArrowUp,
  Globe,
  HeartPulse,
  Inbox,
  KeyRound,
  Forward,
  MailPlus,
  LayoutDashboard,
  Mails,
  MailSearch,
  ScrollText,
  Send,
  ShieldAlert,
  ShieldCheck,
  Users,
  UsersRound,
  Webhook,
  // --- AI drafting ---
  Sparkles,
  // multi-ip
  Network,
  // server settings (marketing on or off)
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import type { RoleGrant } from "./api/types";
import { can, isCampaignOnly, type Capability } from "./permissions";

export interface NavItem {
  /** Unique across the whole menu. */
  id: string;
  /** Path inside the panel, without the /admin base path. */
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown only to roles with this capability. Leave out for every signed-in administrator. */
  requires?: Capability;
}

export interface NavSection {
  id: string;
  label: string;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  { id: "home", label: "Home", items: [{ id: "overview", href: "/", label: "Overview", icon: LayoutDashboard }] },
  {
    id: "mail",
    label: "Mail",
    items: [
      { id: "domains", href: "/domains", label: "Domains", icon: Globe, requires: "mail" },
      { id: "mailboxes", href: "/mailboxes", label: "Mailboxes", icon: Inbox, requires: "mail" },
      { id: "aliases", href: "/aliases", label: "Aliases", icon: AtSign, requires: "mail" },
      // sharing
      { id: "shared-mailboxes", href: "/shared-mailboxes", label: "Shared mailboxes", icon: Mails, requires: "mail" },
      { id: "groups", href: "/groups", label: "Groups", icon: UsersRound, requires: "mail" },
      // delivery
      { id: "delivery", href: "/delivery", label: "Message trace", icon: MailSearch, requires: "mail" },
      // --- AI drafting ---
      { id: "ai", href: "/ai", label: "AI drafting", icon: Sparkles, requires: "mail" },
      // mail-ops
      { id: "held-mail", href: "/held-mail", label: "Held mail", icon: ShieldAlert, requires: "mail" },
      // migration-backup-release: copying mail in from another provider.
      { id: "migrations", href: "/migrations", label: "Move mail in", icon: MailPlus, requires: "mail" },
    ],
  },
  {
    id: "server",
    label: "Server",
    items: [
      { id: "organizations", href: "/organizations", label: "Organisations", icon: Building2, requires: "organizations" },
      { id: "queue", href: "/queue", label: "Mail queue", icon: Send, requires: "queue" },
      { id: "services", href: "/services", label: "Services", icon: HeartPulse, requires: "services" },
      // mail-ops
      { id: "relay", href: "/relay", label: "Outbound relay", icon: Forward, requires: "relay" },
      // migration-backup-release: remote backups are owner-only, like services.
      { id: "backups", href: "/backups", label: "Remote backups", icon: ArchiveRestore, requires: "services" },
      // updates: owner only, like services.
      { id: "updates", href: "/updates", label: "Updates", icon: CircleArrowUp, requires: "services" },
      // multi-ip: the server's public addresses, owner only.
      { id: "ip-addresses", href: "/ip-addresses", label: "IP addresses", icon: Network, requires: "services" },
      // Server-wide choices, owner only: whether marketing is on.
      { id: "server-settings", href: "/settings", label: "Server settings", icon: SlidersHorizontal, requires: "services" },
    ],
  },
  {
    id: "access",
    label: "Access",
    items: [
      { id: "admins", href: "/admins", label: "Administrators", icon: Users, requires: "admins" },
      { id: "tokens", href: "/tokens", label: "API tokens", icon: KeyRound, requires: "tokens" },
      { id: "audit", href: "/audit", label: "Audit log", icon: ScrollText, requires: "audit" },
      // identity: webhooks and single sign-on
      { id: "webhooks", href: "/webhooks", label: "Webhooks", icon: Webhook, requires: "webhooks" },
      { id: "sso", href: "/sso", label: "Single sign-on", icon: FingerprintPattern, requires: "sso" },
    ],
  },
  { id: "account", label: "You", items: [{ id: "account", href: "/account", label: "Account security", icon: ShieldCheck }] },
  // campaigns
  {
    id: "campaigns",
    label: "Campaigns",
    items: [
      { id: "campaigns", href: "/campaigns/mailings", label: "Campaigns", icon: Megaphone, requires: "campaigns" },
      { id: "campaign-analytics", href: "/campaigns/analytics", label: "Analytics", icon: ChartColumn, requires: "campaigns" },
      { id: "campaign-workflows", href: "/campaigns/workflows", label: "Workflows", icon: Workflow, requires: "campaigns" },
      { id: "campaign-lists", href: "/campaigns/lists", label: "Lists", icon: ListChecks, requires: "campaigns" },
      { id: "campaign-templates", href: "/campaigns/templates", label: "Templates", icon: FileText, requires: "campaigns" },
      { id: "sending-domains", href: "/campaigns/sending-domains", label: "Sending domains", icon: Rocket, requires: "campaigns" },
      { id: "campaign-suppressions", href: "/campaigns/suppressions", label: "Suppression list", icon: Ban, requires: "campaigns" },
      { id: "campaign-verification", href: "/campaigns/verification", label: "Address checking", icon: BadgeCheck, requires: "campaigns" },
      // Readable by everyone with campaign access; changed by administrators only.
      { id: "campaign-settings", href: "/campaigns/settings", label: "Settings", icon: Settings2, requires: "campaigns" },
      { id: "campaign-people", href: "/campaigns/people", label: "People", icon: UserRoundCheck, requires: "campaigns.manage" },
    ],
  },
];

/** All an account with campaign access only is shown: campaigns, and its own account. */
const CAMPAIGN_ONLY_SECTIONS = new Set(["campaigns", "account"]);

export interface NavOptions {
  /** Whether marketing is on for the server (GET /auth/me). Off removes the Campaigns section. Default on. */
  campaignsOn?: boolean;
  nav?: NavSection[];
}

/** The menu for these roles, with empty sections removed. */
export function visibleNav(roles: RoleGrant[], { campaignsOn = true, nav = NAV }: NavOptions = {}): NavSection[] {
  const campaignOnly = isCampaignOnly(roles);
  return nav
    .filter((section) => campaignsOn || section.id !== "campaigns")
    .filter((section) => !campaignOnly || CAMPAIGN_ONLY_SECTIONS.has(section.id))
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => !item.requires || can(roles, item.requires)),
    }))
    .filter((section) => section.items.length > 0);
}

/** Pages someone with campaign access only may open: Campaigns (not People) and their own account. */
export function campaignOnlyPath(pathname: string): boolean {
  if (isActivePath(pathname, "/campaigns/people")) return false;
  return isActivePath(pathname, "/campaigns") || isActivePath(pathname, "/account");
}

/** True when `pathname` (without the base path) belongs to `href`. */
export function isActivePath(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

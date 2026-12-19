/**
 * What the "Finish setting up" page shows for each checklist item: the
 * status pill, the guide section, the links to the right admin pages and
 * the provider notes. Kept free of React so it can be tested on its own.
 */

import type { SetupChecklist, SetupItem, SetupItemStatus } from "./api/system";
import { type HelpId, helpUrl } from "./help";
import { webmailSignInUrl } from "./webmail";

export type PillTone = "pass" | "warn" | "neutral" | "brand";

export interface Pill {
  label: string;
  tone: PillTone;
}

const PILLS: Record<SetupItemStatus, Pill> = {
  ok: { label: "Done", tone: "pass" },
  // Amber, never red: a step that needs attention is not an error.
  warn: { label: "Needs attention", tone: "warn" },
  todo: { label: "To do", tone: "neutral" },
  unknown: { label: "Could not check", tone: "neutral" },
};

/** The pill for an item: "Checking" while its live check runs and nothing definite is known. */
export function pillFor(item: Pick<SetupItem, "status" | "checking">): Pill {
  if (item.checking && item.status !== "ok") return { label: "Checking", tone: "brand" };
  return PILLS[item.status];
}

const HELP: Partial<Record<SetupItem["id"], HelpId>> = {
  hostname: "dns-not-pointing",
  reverse_dns: "reverse-dns",
  firewall: "firewall",
  port25_out: "port-25",
  certificate: "certificate",
};

/** The guide's section for an item that is not done, or null. */
export function helpFor(item: Pick<SetupItem, "id" | "status">): string | null {
  if (item.status === "ok") return null;
  const id = HELP[item.id];
  return id ? helpUrl(id) : null;
}

export interface ItemLink {
  label: string;
  href: string;
  /** Outside the admin panel (webmail): a plain link, not a panel route. */
  external: boolean;
  primary: boolean;
}

/** Where each item's buttons go. */
export function linksFor(item: SetupItem, checklist: Pick<SetupChecklist, "domain" | "mailbox">): ItemLink[] {
  const { domain, mailbox } = checklist;
  switch (item.id) {
    case "port25_out":
      return item.status === "ok" ? [] : [{ label: "Outbound relay", href: "/relay", external: false, primary: false }];
    case "domain":
      if (!domain) return [{ label: "Add a domain", href: "/domains/new", external: false, primary: true }];
      if (!domain.verified) return [{ label: `Open ${domain.displayName}`, href: `/domains/${domain.id}`, external: false, primary: true }];
      return [{ label: "View DNS records", href: `/domains/${domain.id}#dns`, external: false, primary: item.status !== "ok" }];
    case "mailbox":
      return mailbox
        ? [{ label: "Open webmail", href: webmailSignInUrl(mailbox.address), external: true, primary: false }]
        : [{ label: "Go to Mailboxes", href: "/mailboxes", external: false, primary: true }];
    case "test_email": {
      const links: ItemLink[] = [];
      if (mailbox) links.push({ label: "Open webmail", href: webmailSignInUrl(mailbox.address), external: true, primary: item.status !== "ok" });
      if (item.status !== "todo") links.push({ label: "Message trace", href: "/delivery", external: false, primary: false });
      return links;
    }
    default:
      return [];
  }
}

/** "5 of 8 done". */
export function progressText(checklist: Pick<SetupChecklist, "done" | "total">): string {
  return `${checklist.done} of ${checklist.total} done`;
}

/** The dashboard card's second sentence. */
export function attentionText(warnings: number): string {
  if (warnings === 0) return "A few steps are left before mail is fully trusted.";
  return warnings === 1 ? "1 step needs attention." : `${warnings} steps need attention.`;
}

export function progressPercent(checklist: Pick<SetupChecklist, "done" | "total">): number {
  return checklist.total > 0 ? Math.round((checklist.done / checklist.total) * 100) : 0;
}

/** True when the dashboard should show the checklist card. */
export function showOnDashboard(checklist: Pick<SetupChecklist, "hidden" | "done" | "total">): boolean {
  return !checklist.hidden && checklist.done < checklist.total;
}

/**
 * How old the install report is, in words. The installer does not write a
 * new one after a failed install or a rolled-back update, so its age matters.
 */
export function reportAge(generatedAt: string, now: Date = new Date()): string {
  const then = new Date(generatedAt);
  if (Number.isNaN(then.getTime())) return "";
  const days = Math.floor((startOfDay(now) - startOfDay(then)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

function startOfDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** A report older than this gets a note that it may be out of date. */
export const REPORT_OLD_DAYS = 7;

export function reportIsOld(generatedAt: string, now: Date = new Date()): boolean {
  const then = Date.parse(generatedAt);
  return Number.isFinite(then) && now.getTime() - then > REPORT_OLD_DAYS * 86_400_000;
}

/** Where to set reverse DNS at a few common providers. Only steps we are sure of; the generic text covers the rest. */
export function reverseDnsSteps(ip: string, hostname: string): { provider: string; steps: string }[] {
  return [
    { provider: "Hetzner Cloud", steps: `Open the server in the Cloud Console, go to Networking, and edit the reverse DNS of ${ip} to ${hostname}.` },
    { provider: "DigitalOcean", steps: `Reverse DNS follows the Droplet's name. Rename the Droplet to ${hostname}.` },
    { provider: "Vultr", steps: `Open the server, go to Settings, then IPv4, and set the reverse DNS of ${ip} to ${hostname}.` },
    { provider: "Hostinger", steps: `In hPanel, open the VPS and look for PTR record in its settings. Set it to ${hostname}.` },
  ];
}

/** One string with every command, one per line, for a single Copy button. */
export function allCommands(commands: string[]): string {
  return commands.join("\n");
}

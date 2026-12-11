export type DocLink = { href: string; title: string; blurb: string };

/** The documentation pages, in reading order. Drives the sidebar and the previous/next links. */
export const docs: { group: string; pages: DocLink[] }[] = [
  {
    group: "Start here",
    pages: [
      { href: "/docs", title: "Overview", blurb: "What Rexo.email is and what this release can do." },
      { href: "/docs/installation", title: "Installation", blurb: "Server requirements, the install command and every option." },
      { href: "/docs/setup", title: "First-time setup", blurb: "Owner account, first domain, DNS records and first mailbox." },
      { href: "/docs/dns", title: "DNS records", blurb: "The records every sending domain needs, and why." },
      // migration-backup-release
      { href: "/docs/moving-to-rexo", title: "Moving to Rexo", blurb: "Copy mailboxes in from another provider and switch over without losing mail." },
    ],
  },
  {
    group: "Running your server",
    pages: [
      { href: "/docs/admin-panel", title: "Managing your server", blurb: "Every screen of the admin panel and what it does." },
      { href: "/docs/webmail", title: "Webmail and mail apps", blurb: "Webmail, and settings for phone and desktop mail apps." },
      { href: "/docs/rexo-command", title: "The rexo command", blurb: "Status, logs, updates, backups and checks from the terminal." },
      { href: "/docs/backups", title: "Backups and updates", blurb: "Daily and remote backups, restoring, signed updates, going back." },
      { href: "/docs/troubleshooting", title: "Troubleshooting", blurb: "Concrete problems and how to fix them." },
      // sharing
      { href: "/docs/sharing", title: "Shared mailboxes and groups", blurb: "Team inboxes, delegation, and group addresses with moderation." },
      // Workspace: calendar and contacts in webmail, synced over CalDAV and CardDAV.
      { href: "/docs/calendar-contacts", title: "Calendar and contacts", blurb: "Calendar, address book, invitations and phone sync." },
      // --- AI drafting ---
      { href: "/docs/ai-drafting", title: "AI drafting", blurb: "Providers, self-hosted models, training per domain, privacy and limits." },
    ],
  },
  {
    group: "Sending",
    pages: [
      { href: "/docs/deliverability", title: "Deliverability basics", blurb: "Why mail reaches the inbox, or does not." },
      { href: "/docs/warm-up", title: "Domain warm-up", blurb: "Building a new domain's reputation, step by step." },
      { href: "/docs/campaigns", title: "Campaigns", blurb: "Newsletters to opted-in lists: consent, sign-up forms, unsubscribes, bounces and reports." },
    ],
  },
  {
    group: "Building",
    pages: [{ href: "/docs/api", title: "API reference", blurb: "Every endpoint, with authentication, errors and examples." }],
  },
];

export const docPages: DocLink[] = docs.flatMap((g) => g.pages);

export function neighbours(href: string) {
  const i = docPages.findIndex((p) => p.href === href);
  return { prev: i > 0 ? docPages[i - 1] : null, next: i >= 0 && i < docPages.length - 1 ? docPages[i + 1] : null };
}

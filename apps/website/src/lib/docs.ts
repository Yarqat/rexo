export type DocLink = { href: string; title: string; blurb: string };

/** The documentation pages, in reading order. Drives the sidebar and the previous/next links. */
export const docs: { group: string; pages: DocLink[] }[] = [
  {
    group: "Start here",
    pages: [
      { href: "/docs", title: "Overview", blurb: "What Rexo.email is and where the project stands." },
      { href: "/docs/getting-started", title: "Getting started", blurb: "What you need and how installation will work." },
      { href: "/docs/dns", title: "DNS records", blurb: "The five records every sending domain needs." },
    ],
  },
  {
    group: "Sending",
    pages: [
      { href: "/docs/deliverability", title: "Deliverability basics", blurb: "Why mail reaches the inbox, or does not." },
      { href: "/docs/warm-up", title: "Domain warm-up", blurb: "Building a new domain's reputation, step by step." },
      { href: "/docs/campaigns", title: "Campaigns", blurb: "Newsletters and bulk email done properly." },
    ],
  },
  {
    group: "Building",
    pages: [{ href: "/docs/api", title: "API and integrations", blurb: "Connect your own apps and tools." }],
  },
];

export const docPages: DocLink[] = docs.flatMap((g) => g.pages);

export function neighbours(href: string) {
  const i = docPages.findIndex((p) => p.href === href);
  return { prev: i > 0 ? docPages[i - 1] : null, next: i >= 0 && i < docPages.length - 1 ? docPages[i + 1] : null };
}

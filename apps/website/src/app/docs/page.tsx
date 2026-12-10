import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Callout, DocPage, H2, List, P } from "@/components/docs";
import { docs } from "@/lib/docs";
import { pageMeta } from "@/lib/seo";
import { site } from "@/lib/site";

export const metadata = pageMeta({
  title: "Documentation",
  description:
    "Rexo.email documentation: getting started, DNS records, deliverability, domain warm-up, campaigns, and the API for connecting your own apps.",
  path: "/docs",
});

export default function DocsHome() {
  return (
    <DocPage
      href="/docs"
      title="Rexo.email documentation"
      lede="Everything you need to run your own email: how to set it up, how to get mail delivered, and how to connect it to the rest of your tools."
    >
      <Callout title="Where the project stands">
        Rexo.email is pre-release, so there is nothing to install yet. The guides on DNS, deliverability and warm-up
        apply to any mail server and are useful today. Pages about Rexo itself describe the planned design and say so
        at the top.
      </Callout>

      <H2 id="what">What Rexo.email is</H2>
      <P>
        Rexo.email is a free, open-source email and workspace server that you host on your own Linux server. One
        installation gives you mailboxes, webmail, calendar, contacts and campaigns for as many domains and
        organisations as the server can carry, with no fee per user.
      </P>
      <List
        items={[
          "Mail for any number of domains, with a webmail app and standard access for phone and desktop mail apps",
          "Calendar and contacts that sync with the apps already on your devices",
          "An admin panel for organisations, domains, mailboxes, backups and DNS health",
          "Campaigns for newsletters, with a warm-up schedule and address checking",
          "An API and webhooks so your own software can manage mail and react to events",
        ]}
      />

      <H2 id="guides">Guides</H2>
      <div className="grid gap-6">
        {docs.map((g) => (
          <section key={g.group}>
            <h3 className="label text-xs text-muted">{g.group}</h3>
            <ul className="mt-3 grid gap-2.5 sm:grid-cols-2">
              {g.pages
                .filter((p) => p.href !== "/docs")
                .map((p) => (
                  <li key={p.href}>
                    <Link href={p.href} className="group flex h-full items-start gap-3 rounded-2xl border border-line p-4 transition-colors hover:border-brand">
                      <span className="flex-1">
                        <span className="heading block">{p.title}</span>
                        <span className="mt-0.5 block text-sm text-muted">{p.blurb}</span>
                      </span>
                      <ArrowRight className="mt-1 size-4 shrink-0 text-muted transition-transform group-hover:translate-x-1 group-hover:text-brand-text" aria-hidden />
                    </Link>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>

      <H2 id="help">Getting help</H2>
      <P>
        Write to <a className="font-semibold text-brand-text underline underline-offset-4" href={`mailto:${site.supportEmail}`}>{site.supportEmail}</a>{" "}
        or use the <Link className="font-semibold text-brand-text underline underline-offset-4" href="/#contact">contact form</Link>.
        {site.github && (
          <>
            {" "}
            The source code, issues and discussions are on{" "}
            <a className="font-semibold text-brand-text underline underline-offset-4" href={site.github} target="_blank" rel="noopener noreferrer">
              GitHub
            </a>
            .
          </>
        )}
      </P>
    </DocPage>
  );
}

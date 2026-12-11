import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { A, Callout, Code, DocPage, H2, H3, List, P } from "@/components/docs";
import { docs } from "@/lib/docs";
import { pageMeta } from "@/lib/seo";
import { site } from "@/lib/site";

export const metadata = pageMeta({
  title: "Documentation",
  description:
    "Rexo.email documentation: installation, first-time setup, the admin panel, webmail and mail apps, calendar and contacts, backups and updates, troubleshooting, DNS records, deliverability and the API.",
  path: "/docs",
});

export default function DocsHome() {
  return (
    <DocPage
      href="/docs"
      title="Rexo.email documentation"
      lede="Everything you need to run your own email: how to install it, how to look after it, how to get mail delivered, and how to connect it to your own tools."
    >
      <Callout title="Where the project stands">
        Rexo.email can be installed today with one command. It is an early release, so try it on a fresh server first.
        Features planned for later releases are marked as such wherever they are mentioned.
      </Callout>
      <Code label="Install on a fresh Linux server" copy>
        {site.installCommand}
      </Code>
      <P>
        Read <A href="/docs/installation">Installation</A> before you run it: it lists what the server needs and what
        the installer changes.
      </P>

      <H2 id="what">What Rexo.email is</H2>
      <P>
        Rexo.email is a free, open-source email server that you host on your own Linux server. One installation gives
        you mailboxes, webmail, a calendar and an address book for as many domains and organisations as the server can carry, with no fee per user.
      </P>
      <H3 id="today">In this release</H3>
      <List
        items={[
          "Mail for any number of domains and organisations, with spam filtering, DKIM signing and optional virus scanning",
          "Webmail in the browser, and standard IMAP and SMTP for phone and desktop mail apps",
          "Calendar and contacts in webmail, with email invitations, synced with the calendar and contacts apps on your phone and computer",
          "Automatic replies, filters and forwarding, with forwarded mail rewritten so it is not rejected as forged",
          "An admin panel for organisations, domains, mailboxes, aliases, administrators, DNS checks, the mail queue and the audit log",
          "Shared mailboxes such as support@, delegation of a mailbox to a colleague, and group addresses with moderation",
          "Two-step sign-in for administrators, with an authenticator app or passkeys",
          "App passwords for mail apps, and passkeys as a second step in webmail",
          "Single sign-on for administrators through OpenID Connect or LDAP",
          "A REST API with tokens, so your own software can manage domains and mailboxes, and signed webhooks",
          "Campaigns for opted-in lists, with sending subdomains, a warm-up schedule and address checking",
          "A rexo command on the server for status, logs, updates, backups and restores",
          <>AI drafting in webmail, off until you switch it on for a domain, with the AI provider of your choice or a model you run yourself (<A key="ai" href="/docs/ai-drafting">AI drafting</A>)</>,
          "Daily backups on the server, and encrypted backups to S3-compatible storage or your own server over SFTP",
          "Moving mail in from Gmail, Microsoft 365, Yahoo, iCloud, Zoho or any other IMAP server",
          "Signed releases: the installer and updates check the signature before installing anything",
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

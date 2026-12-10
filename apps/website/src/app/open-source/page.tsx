import { BookOpen, Code2, HeartHandshake, Scale, ShieldAlert, Unlock } from "lucide-react";
import { JsonLd } from "@/components/json-ld";
import { Reveal, Stagger, StaggerItem } from "@/components/motion";
import { ClosingCta, SectionHead } from "@/components/sections";
import { Container, PageHero } from "@/components/ui";
import { breadcrumb, pageMeta } from "@/lib/seo";
import { site } from "@/lib/site";

export const metadata = pageMeta({
  title: "Open source: licence, principles and what Rexo.email is built on",
  description:
    "Rexo.email is free, open-source software under the AGPL-3.0 licence, built on Postfix, Dovecot, Rspamd, PostgreSQL and Caddy. No per-user fees, no licence limits.",
  path: "/open-source",
});

const promises = [
  { icon: Unlock, color: "var(--brand)", t: "Free, without limits", b: "No cap on domains, mailboxes or organisations is built into the software, and no feature sits behind a paid tier." },
  { icon: Code2, color: "var(--violet)", t: "All of it is open", b: "The installer, the admin panel, the webmail and the workspace are published under one licence. You can read every line that touches your mail." },
  { icon: Scale, color: "var(--pink)", t: `Licensed ${site.license}`, b: "The proposed licence for Rexo's own code. If someone offers a changed version as a service, they must share their changes too." },
  { icon: HeartHandshake, color: "var(--orange)", t: "Standing on good work", b: "Rexo packages mature projects and keeps every one of their licences and notices intact." },
  { icon: ShieldAlert, color: "var(--mint)", t: "Honest about limits", b: "No software can promise inbox placement or perfect uptime. Rexo states what was measured and says so when something was not." },
  { icon: BookOpen, color: "var(--sky)", t: "Yours to leave", b: "Mail, contacts and calendars export in standard formats. Moving away should be as easy as moving in." },
];

const stack = [
  { n: "Postfix", r: "Sends and receives mail between servers", href: "https://www.postfix.org" },
  { n: "Dovecot", r: "Stores mailboxes and serves them to mail apps", href: "https://www.dovecot.org" },
  { n: "Rspamd", r: "Filters spam and signs outgoing mail", href: "https://rspamd.com" },
  { n: "ClamAV", r: "Scans attachments for malware, optional", href: "https://www.clamav.net" },
  { n: "PostgreSQL", r: "Holds domains, accounts and settings", href: "https://www.postgresql.org" },
  { n: "Caddy", r: "Issues and renews certificates automatically", href: "https://caddyserver.com" },
  { n: "Restic", r: "Makes encrypted, verifiable backups", href: "https://restic.net" },
  { n: "Docker Compose", r: "Runs every part in its own container", href: "https://docs.docker.com/compose/" },
];

export default function OpenSourcePage() {
  return (
    <>
      <PageHero
        eyebrow="Open source"
        title={
          <>
            Free software, <span className="hl">built in the open.</span>
          </>
        }
        lede="Rexo.email costs nothing to use and hides nothing about how it works. You pay only for what you rent from others: the server and the domain name."
      />

      <section className="py-20 sm:py-24" aria-labelledby="promises">
        <Container>
          <h2 id="promises" className="sr-only">
            Principles
          </h2>
          <Stagger className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {promises.map((p) => (
              <StaggerItem key={p.t} className="rounded-[2rem] border border-line bg-surface p-7">
                <div style={{ "--a": p.color } as React.CSSProperties}>
                  <span className="grid size-12 place-items-center rounded-2xl bg-[var(--a)] text-white shadow-[0_10px_24px_-8px_var(--a)]">
                    <p.icon className="size-5" aria-hidden />
                  </span>
                  <h3 className="heading mt-6 text-2xl">{p.t}</h3>
                  <p className="prose-body mt-2 text-muted">{p.b}</p>
                </div>
              </StaggerItem>
            ))}
          </Stagger>
        </Container>
      </section>

      <section className="bg-blush py-20 sm:py-24" aria-labelledby="stack">
        <Container>
          <SectionHead
            center
            className="mb-14"
            eyebrow="Built on"
            title={
              <span id="stack">
                The software <span className="hl">underneath.</span>
              </span>
            }
            lede="Rexo does not rewrite mail transport, storage or filtering. It installs these projects, configures them to work together and adds the interface."
          />
          <Stagger as="ul" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {stack.map((s) => (
              <StaggerItem as="li" key={s.n}>
                <a
                  href={s.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block h-full rounded-3xl border border-line bg-surface p-6 transition-colors hover:border-brand"
                >
                  <span className="heading block text-xl">{s.n}</span>
                  <span className="prose-body mt-1.5 block text-sm text-muted">{s.r}</span>
                </a>
              </StaggerItem>
            ))}
          </Stagger>
        </Container>
      </section>

      <section className="py-20 sm:py-24" aria-labelledby="code">
        <Container>
          <Reveal className="mx-auto max-w-[760px] rounded-[2rem] border border-line bg-surface p-8 text-center shadow-lift sm:p-12">
            <h2 id="code" className="display text-4xl sm:text-5xl">
              Where is the code?
            </h2>
            {site.github ? (
              <p className="prose-body mt-4 text-lg text-muted">
                The source is on GitHub. Issues, ideas and pull requests are welcome.{" "}
                <a href={site.github} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-text underline underline-offset-4">
                  Open the repository
                </a>
              </p>
            ) : (
              <p className="prose-body mt-4 text-lg text-muted">
                The public repository opens with the first release, together with the contribution guide and the
                security policy. Until then, send us a message from the contact form and we will tell you the day it is live.
              </p>
            )}
          </Reveal>
        </Container>
      </section>

      <ClosingCta />
      <JsonLd data={breadcrumb("Open source", "/open-source")} />
    </>
  );
}

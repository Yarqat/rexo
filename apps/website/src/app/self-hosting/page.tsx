import Link from "next/link";
import { Faq } from "@/components/faq";
import { JsonLd } from "@/components/json-ld";
import { MessagePath } from "@/components/message-path";
import { Reveal, Stagger, StaggerItem } from "@/components/motion";
import { ClosingCta, SectionHead, VpsCallout } from "@/components/sections";
import { Terminal } from "@/components/terminal";
import { Container, PageHero } from "@/components/ui";
import { CopyButton } from "@/components/copy-button";
import { faqs } from "@/lib/content";
import { site } from "@/lib/site";
import { breadcrumb, pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Self-hosting: server requirements, ports and DNS for your own mail server",
  description:
    "What you need to host Rexo.email: a Linux VPS with a static IP, the ports to open, the DNS records to add, and what the one-command installer checks before it changes anything.",
  path: "/self-hosting",
});

const profiles = [
  { name: "Minimum", cpu: "1 core", ram: "2 GB", disk: "8 GB free", use: "Installs and runs, slowly. Virus scanning off. Fine for trying Rexo out.", color: "var(--mint)" },
  { name: "Recommended", cpu: "2 cores", ram: "2 GB or more", disk: "20 GB + mail", use: "The installer's recommended starting point. Add disk for every mailbox you host.", color: "var(--brand)" },
  { name: "Virus scanning", cpu: "2 cores", ram: "4 GB or more", disk: "20 GB + mail", use: "Needed to turn on ClamAV virus scanning, which holds its signatures in memory.", color: "var(--pink)" },
];

const ports = [
  { p: "25", what: "Mail between servers", state: "Required" },
  { p: "465", what: "Sending from mail apps, encrypted from the start", state: "On" },
  { p: "587", what: "Sending from mail apps, encryption required", state: "On" },
  { p: "993", what: "Reading mail from apps (IMAP), encrypted", state: "On" },
  { p: "443", what: "Webmail, admin panel and API", state: "On" },
  { p: "80", what: "Certificate checks and redirect to the secure site", state: "On" },
  { p: "4190", what: "Mail filter rules from apps that support ManageSieve", state: "On" },
];

const dns = [
  { r: "MX", why: "Tells other servers where to deliver mail for your domain." },
  { r: "SPF", why: "Lists which servers may send mail as your domain." },
  { r: "DKIM", why: "Lets receivers verify that a message really came from you. Rexo makes the key." },
  { r: "DMARC", why: "Tells receivers what to do with mail that fails those checks, and where to report." },
  { r: "PTR", why: "The reverse record for your server's address. Set it at your VPS provider, not in your DNS zone." },
];

const hostingFaq = faqs.filter((f) =>
  ["Can I install Rexo.email today?", "What do I need to run it?", "Will my mail land in the inbox?", "What is it built on?"].includes(f.q),
);

export default function SelfHostingPage() {
  return (
    <>
      <PageHero
        eyebrow="Self-hosting"
        title={
          <>
            Your server. <span className="hl">One command.</span>
          </>
        }
        lede="A clean Linux VPS and a domain name are all you bring. The installer checks the server first and tells you plainly if something will stop mail from flowing."
      />

      <section className="py-20 sm:py-24" aria-labelledby="installer">
        <Container className="grid items-center gap-12 lg:grid-cols-[1fr_1.15fr] lg:gap-16">
          <div>
            <SectionHead
              eyebrow="The installer"
              title={
                <span id="installer">
                  Checks first, <span className="hl">then asks.</span>
                </span>
              }
              lede="Nothing is installed until you have seen the plan and said yes. If your provider blocks mail traffic, you find out here and not after your first lost message."
            />
            <Stagger as="ul" className="mt-8 grid gap-3">
              {[
                "Runs on Debian, Ubuntu, RHEL, Rocky, AlmaLinux, CentOS Stream, Fedora, Amazon Linux 2023, openSUSE, SLES, Arch and Alpine, on x86_64 and arm64",
                "Refuses to install next to a hosting control panel or another mail server",
                "Never changes your firewall: it prints the commands for you to run",
                "Safe to run again: it repairs and updates, and keeps your passwords and mail",
                "Uninstall removes only what it added and keeps your mail by default",
              ].map((t) => (
                <StaggerItem as="li" key={t} className="flex gap-3">
                  <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full bg-brand" />
                  <span className="prose-body">{t}</span>
                </StaggerItem>
              ))}
            </Stagger>
            <div className="mt-8 overflow-hidden rounded-2xl bg-[#0f1626] text-white">
              <div className="flex items-center gap-3 border-b border-white/10 px-4 py-1.5">
                <span className="label py-1 text-[0.65rem] text-white/60">Install on a fresh server</span>
                <CopyButton text={site.installCommand} className="ml-auto" />
              </div>
              <pre className="overflow-x-auto p-4 font-mono text-[0.82rem] leading-relaxed">
                <code>{site.installCommand}</code>
              </pre>
            </div>
            <p className="prose-body mt-4 text-sm text-muted">
              An early release: try it on a fresh server first. Prefer to read the script before running it? The{" "}
              <Link className="font-semibold text-brand-text underline underline-offset-4" href="/docs/installation">
                installation guide
              </Link>{" "}
              shows how, and lists every option.
            </p>
          </div>
          <Reveal y={50}>
            <Terminal />
          </Reveal>
        </Container>
      </section>

      <section className="bg-blush py-20 sm:py-24" aria-labelledby="sizes">
        <Container>
          <SectionHead
            center
            className="mb-14"
            eyebrow="Server size"
            title={
              <span id="sizes">
                Pick a server <span className="hl">that fits.</span>
              </span>
            }
            lede="These are the limits the installer checks, not measured capacity figures. Most of the disk goes to mail, so size it to the mailboxes you will host. You also need a static public IP address, a hostname and root access."
          />
          <Stagger className="grid gap-4 md:grid-cols-3">
            {profiles.map((p) => (
              <StaggerItem key={p.name} className="rounded-[2rem] border border-line bg-surface p-7">
                <div style={{ "--a": p.color } as React.CSSProperties}>
                  <p className="inline-block rounded-full bg-[var(--a)] px-3 py-1 text-sm font-semibold text-white">{p.name}</p>
                  <dl className="mt-6 grid gap-4">
                    {[
                      ["Processor", p.cpu],
                      ["Memory", p.ram],
                      ["Disk", p.disk],
                    ].map(([k, v]) => (
                      <div key={k} className="flex items-baseline justify-between border-b border-line pb-3">
                        <dt className="text-sm text-muted">{k}</dt>
                        <dd className="heading text-xl tabular-nums">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="prose-body mt-5 text-muted">{p.use}</p>
                </div>
              </StaggerItem>
            ))}
          </Stagger>
          <VpsCallout className="mt-6" />
        </Container>
      </section>

      <section className="py-20 sm:py-24" aria-labelledby="network">
        <Container className="grid gap-12 lg:grid-cols-2">
          <Reveal>
            <h2 id="network" className="display text-4xl sm:text-5xl">
              Ports to open
            </h2>
            <p className="prose-body mt-4 text-muted">
              Only these face the internet. The database and everything else stay private inside the server.
            </p>
            <table className="mt-8 w-full text-left">
              <caption className="sr-only">Network ports used by Rexo.email</caption>
              <thead>
                <tr className="label border-b border-line-strong text-[0.7rem] text-muted">
                  <th scope="col" className="py-3 pr-4">Port</th>
                  <th scope="col" className="py-3 pr-4">Used for</th>
                  <th scope="col" className="py-3 text-right">Default</th>
                </tr>
              </thead>
              <tbody>
                {ports.map((r) => (
                  <tr key={r.p} className="border-b border-line">
                    <th scope="row" className="py-3.5 pr-4 font-mono text-lg font-semibold tabular-nums">{r.p}</th>
                    <td className="py-3.5 pr-4 text-muted">{r.what}</td>
                    <td className="py-3.5 text-right text-sm font-semibold">{r.state}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Reveal>
          <Reveal delay={0.1}>
            <h2 className="display text-4xl sm:text-5xl">Records to add</h2>
            <p className="prose-body mt-4 text-muted">
              The setup wizard shows the exact value of each one for your domain, then checks that it is live.
            </p>
            <ul className="mt-8 grid gap-3">
              {dns.map((d) => (
                <li key={d.r} className="flex gap-4 rounded-2xl border border-line bg-surface p-5">
                  <span className="grid h-10 w-16 shrink-0 place-items-center rounded-xl bg-mint-tint font-mono text-sm font-bold text-mint">{d.r}</span>
                  <span className="prose-body text-muted">{d.why}</span>
                </li>
              ))}
            </ul>
          </Reveal>
        </Container>
      </section>

      <section className="border-y border-line bg-blush py-20 sm:py-24" aria-labelledby="inside">
        <Container>
          <SectionHead
            center
            className="mb-16"
            eyebrow="What gets installed"
            title={
              <span id="inside">
                Proven parts, <span className="hl">set up for you.</span>
              </span>
            }
            lede="Follow one message from the internet to an inbox."
          />
          <MessagePath />
        </Container>
      </section>

      <section className="py-20 sm:py-24" aria-labelledby="hosting-faq">
        <Container className="grid gap-12 lg:grid-cols-[0.8fr_1.4fr]">
          <SectionHead eyebrow="Questions" title={<span id="hosting-faq">Before you rent a server.</span>} />
          <Reveal>
            <Faq items={hostingFaq} />
          </Reveal>
        </Container>
      </section>

      <ClosingCta />
      <JsonLd data={breadcrumb("Self-hosting", "/self-hosting")} />
    </>
  );
}

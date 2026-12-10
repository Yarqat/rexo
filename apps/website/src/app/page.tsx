import { Building2, Mail } from "lucide-react";
import { Hero } from "@/components/hero";
import { ContactForm } from "@/components/contact-form";
import { Marquee, Reveal, Stagger, StaggerItem } from "@/components/motion";
import { Extras } from "@/components/extras";
import { Terminal } from "@/components/terminal";
import { Bento } from "@/components/bento";
import { MessagePath } from "@/components/message-path";
import { CostCalculator } from "@/components/cost-calculator";
import { Faq } from "@/components/faq";
import { ClosingCta, SectionHead, VpsCallout } from "@/components/sections";
import { Button, Container } from "@/components/ui";
import { JsonLd } from "@/components/json-ld";
import { faqs, featureCount } from "@/lib/content";
import { contact, site } from "@/lib/site";

const standards = ["SMTP", "IMAP", "CalDAV", "CardDAV", "SPF", "DKIM", "DMARC", "MTA-STS", "Sieve", "TLS 1.3", "ACME"];

export default function Home() {
  return (
    <>
      <Hero />

      <div className="border-y border-line bg-bg py-5 text-ink">
        <p className="sr-only">Standards Rexo.email is built on: {standards.join(", ")}.</p>
        <Marquee items={standards} />
      </div>

      {/* Beyond the inbox */}
      <section className="py-20 sm:py-24" aria-labelledby="beyond">
        <Container>
          <SectionHead
            center
            className="mb-14"
            eyebrow="More than an inbox"
            title={
              <span id="beyond">
                Write faster, send smarter, <span className="hl">know it arrived.</span>
              </span>
            }
            lede="Six tools sit inside the same app as your mail. Each one is optional and off until you switch it on."
          />
          <Extras />
        </Container>
      </section>

      {/* Install */}
      <section className="bg-blush py-20 sm:py-24" aria-labelledby="install">
        <Container className="grid items-center gap-12 lg:grid-cols-[1fr_1.15fr] lg:gap-16">
          <div>
            <SectionHead
              eyebrow="Installation"
              title={
                <span id="install">
                  One command. <span className="hl">Checked first.</span>
                </span>
              }
              lede="The installer inspects the server, tells you what would stop mail from flowing, shows you its plan and waits for a yes."
            />
            <Stagger as="ul" className="mt-8 grid gap-3">
              {[
                "Refuses to overwrite an existing mail server or control panel",
                "Tests port 25 and reverse DNS, the two things providers most often block",
                "Safe to run again: it resumes and repairs instead of starting over",
              ].map((t) => (
                <StaggerItem as="li" key={t} className="flex gap-3">
                  <span className="mt-2 size-2 shrink-0 rotate-45 bg-brand" aria-hidden />
                  <span className="prose-body">{t}</span>
                </StaggerItem>
              ))}
            </Stagger>
            <Reveal className="mt-9">
              <Button href="/self-hosting" variant="ink">
                Requirements and ports
              </Button>
            </Reveal>
          </div>
          <Reveal y={50}>
            <Terminal />
          </Reveal>
        </Container>
      </section>

      {/* Features */}
      <section className="py-20 sm:py-24" aria-labelledby="built-in">
        <Container>
          <SectionHead
            split
            className="mb-14"
            eyebrow="Built in"
            title={
              <span id="built-in">
                The parts that usually <span className="hl">take a weekend each.</span>
              </span>
            }
            lede="Everything below ships in the box. Nothing is a paid add-on, because there are no paid add-ons."
          />
          <Bento />
          <Reveal className="mt-10 flex justify-center">
            <Button href="/features" variant="ghost">
              All {featureCount} features, A to Z
            </Button>
          </Reveal>
        </Container>
      </section>

      {/* Message path */}
      <section className="border-y border-line bg-blush py-20 sm:py-24" aria-labelledby="path">
        <Container>
          <SectionHead
            center
            className="mb-16"
            eyebrow="Under the hood"
            title={
              <span id="path">
                Proven mail software, <span className="hl">wired together for you.</span>
              </span>
            }
            lede="Rexo does not reinvent mail transport or spam filtering. It sets up the tools that already carry much of the world's mail and gives them the interface they never had. Follow one message through."
          />
          <MessagePath />
        </Container>
      </section>

      {/* Cost */}
      <section className="bg-bg p-2 sm:p-3" aria-labelledby="cost">
        <div className="field rounded-[1.75rem] py-16 sm:rounded-[2.5rem] sm:py-24">
          <Container>
            <SectionHead
              center
              className="mb-12"
              eyebrow="The arithmetic"
              title={
                <span id="cost">
                  Pay for a server, <span className="hl">not for every person on it.</span>
                </span>
              }
              lede="Hosted suites charge per mailbox. A server costs the same whether it holds five mailboxes or fifty. Put in your own numbers."
            />
            <Reveal y={40}>
              <CostCalculator />
            </Reveal>
            <VpsCallout className="mt-5" />
          </Container>
        </div>
      </section>

      {/* FAQ */}
      <section className="bg-blush py-20 sm:py-24" aria-labelledby="questions">
        <Container className="grid gap-10 lg:grid-cols-[0.85fr_1.35fr] lg:gap-16">
          <div className="lg:sticky lg:top-28 lg:self-start">
            <SectionHead
              eyebrow="Questions"
              title={
                <span id="questions">
                  Straight <span className="hl">answers.</span>
                </span>
              }
              lede="What people ask before they move their email to their own server."
            />
            <Reveal delay={0.1} className="mt-8 rounded-2xl border border-line bg-surface p-5">
              <p className="heading text-lg">Did not find yours?</p>
              <p className="prose-body mt-1 text-muted">Send it to us and a person will answer.</p>
              <Button href={contact} variant="ink" className="mt-4 h-11 px-5 text-sm">
                Ask a question
              </Button>
            </Reveal>
          </div>
          <Reveal>
            <Faq items={faqs} />
          </Reveal>
        </Container>
      </section>

      {/* Contact */}
      <section id="contact" className="scroll-mt-24 py-20 sm:py-24" aria-labelledby="contact-h">
        <Container className="grid items-center gap-10 lg:grid-cols-[1fr_1.15fr] lg:gap-16">
          <div>
            <SectionHead
              eyebrow="Contact"
              title={
                <span id="contact-h">
                  Tell us what <span className="hl">you need.</span>
                </span>
              }
              lede="Leave your details and a short note. We read every message and reply by email."
            />
            <Stagger as="dl" className="mt-8 grid gap-3">
              <StaggerItem className="flex items-center gap-4 rounded-2xl border border-line bg-surface p-4">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand-text">
                  <Mail className="size-5" aria-hidden />
                </span>
                <div>
                  <dt className="text-sm text-muted">Email us directly</dt>
                  <dd>
                    <a href={`mailto:${site.supportEmail}`} className="heading text-lg underline-offset-4 hover:text-brand-text hover:underline">
                      {site.supportEmail}
                    </a>
                  </dd>
                </div>
              </StaggerItem>
              <StaggerItem className="flex items-center gap-4 rounded-2xl border border-line bg-surface p-4">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-mint-tint text-mint">
                  <Building2 className="size-5" aria-hidden />
                </span>
                <div>
                  <dt className="text-sm text-muted">Made by</dt>
                  <dd>
                    <a href={site.maker.href} target="_blank" rel="noopener" className="heading text-lg underline-offset-4 hover:text-brand-text hover:underline">
                      {site.maker.domain}
                    </a>
                  </dd>
                </div>
              </StaggerItem>
            </Stagger>
          </div>
          <Reveal y={40}>
            <ContactForm />
          </Reveal>
        </Container>
      </section>

      <ClosingCta />

      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "SoftwareApplication",
              name: site.name,
              description: site.description,
              url: site.url,
              applicationCategory: "CommunicationApplication",
              applicationSubCategory: "Email server",
              operatingSystem: "Linux (Debian, Ubuntu, RHEL family, Fedora, Amazon Linux 2023, openSUSE, SLES, Arch, Alpine)",
              license: "https://www.gnu.org/licenses/agpl-3.0.html",
              isAccessibleForFree: true,
              creativeWorkStatus: site.stage,
              offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
              featureList: [
                "Self-hosted email for unlimited domains",
                "Built-in webmail",
                "Calendar and contacts with CalDAV and CardDAV",
                "AI email drafting trained per domain",
                "Email address verification",
                "Newsletters and campaigns for opted-in lists",
                "Domain warm-up schedule",
                "REST API and webhooks",
                "Sent, delivered and read status",
                "Multi-organisation administration",
                "DNS and deliverability health centre",
                "Encrypted backups and restore",
                "One-command installer",
              ],
            },
            {
              "@type": "FAQPage",
              mainEntity: faqs.map((f) => ({
                "@type": "Question",
                name: f.q,
                acceptedAnswer: { "@type": "Answer", text: f.a },
              })),
            },
          ],
        }}
      />
    </>
  );
}

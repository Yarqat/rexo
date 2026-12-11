import { CalendarDays, Mail, Megaphone, Users } from "lucide-react";
import { Extras } from "@/components/extras";
import { JsonLd } from "@/components/json-ld";
import { Reveal, Stagger, StaggerItem } from "@/components/motion";
import { ProductStage } from "@/components/product-stage";
import { ClosingCta, SectionHead } from "@/components/sections";
import { Container, PageHero } from "@/components/ui";
import { breadcrumb, pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Workspace: webmail, calendar and contacts on your own server",
  description:
    "One self-hosted app for mail, calendar, contacts and campaigns. Shared inboxes, invitations that open as events, phone sync over CalDAV and CardDAV, AI drafting and delivery status.",
  path: "/workspace",
});

const areas = [
  {
    icon: Mail,
    color: "var(--brand)",
    name: "Mail",
    lede: "A fast three-pane inbox that works as well on a phone as on a wide screen.",
    points: [
      "Labels, folders, threads and search across everything",
      "Shared inboxes like support@ with send-as, no shared password",
      "Remote images blocked until you ask, so senders cannot track opens",
      "Rules built in a form, saved in a standard format other apps read",
      "Keyboard shortcuts for everything, all of them changeable",
    ],
  },
  {
    icon: CalendarDays,
    color: "var(--violet)",
    name: "Calendar",
    lede: "Your week next to your inbox, synced with the calendar app already on your phone.",
    points: [
      "Invitations in mail open as events with accept, maybe and decline",
      "Invite guests by email; they get updates and cancellations automatically",
      "Several calendars, each with its own colour, and repeating events",
      "Syncs over CalDAV with Apple, Android and desktop calendars",
      "A time zone for each event, so meetings across borders line up",
    ],
  },
  {
    icon: Users,
    color: "var(--orange)",
    name: "Contacts",
    lede: "Everyone you write to, in one address book that follows you to your phone.",
    points: [
      "Groups, notes, phone numbers, addresses and birthdays",
      "Import and export as vCard or CSV",
      "Syncs over CardDAV with your phone's own contacts app",
      "Suggestions as you type a recipient",
    ],
  },
  {
    icon: Megaphone,
    color: "var(--pink)",
    name: "Campaigns",
    lede: "Newsletters and announcements for the people who signed up to hear from you.",
    points: [
      "Subscriber lists with opt-in records and one-click unsubscribe",
      "Bounces and complaints handled, bad addresses suppressed",
      "Sent from a separate subdomain to protect everyday mail",
      "Check a list with a verification service before you send",
      "A warm-up schedule that raises a new domain's volume gradually",
    ],
  },
];

export default function WorkspacePage() {
  return (
    <>
      <PageHero
        eyebrow="Workspace"
        title={
          <>
            One app for <span className="hl">the whole working day.</span>
          </>
        }
        lede="Mail, calendar, contacts and campaigns share one sign-in, one search and one design, and all of it runs on your server."
      />

      <section className="py-16 sm:py-24" aria-label="Product preview">
        <Container>
          <ProductStage />
        </Container>
      </section>

      <section className="bg-blush py-20 sm:py-24" aria-labelledby="areas">
        <Container>
          <SectionHead
            center
            className="mb-14"
            eyebrow="What is inside"
            title={
              <span id="areas">
                Four areas, <span className="hl">one place.</span>
              </span>
            }
          />
          <div className="grid gap-4 md:grid-cols-2">
            {areas.map((a, i) => (
              <Reveal
                key={a.name}
                delay={(i % 2) * 0.08}
                className="rounded-[2rem] border border-line bg-surface p-7 sm:p-9"
              >
                <div style={{ "--a": a.color } as React.CSSProperties}>
                  <span className="grid size-12 place-items-center rounded-2xl bg-[var(--a)] text-white shadow-[0_10px_24px_-8px_var(--a)]">
                    <a.icon className="size-5" aria-hidden />
                  </span>
                  <h3 className="display mt-6 text-4xl">{a.name}</h3>
                  <p className="prose-body mt-3 text-lg text-muted">{a.lede}</p>
                  <Stagger as="ul" className="mt-6 grid gap-3">
                    {a.points.map((p) => (
                      <StaggerItem as="li" key={p} className="flex gap-3">
                        <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full bg-[var(--a)]" />
                        <span className="prose-body">{p}</span>
                      </StaggerItem>
                    ))}
                  </Stagger>
                </div>
              </Reveal>
            ))}
          </div>
        </Container>
      </section>

      <section className="py-20 sm:py-24" aria-labelledby="extras">
        <Container>
          <SectionHead
            center
            className="mb-14"
            eyebrow="More than an inbox"
            title={
              <span id="extras">
                Write faster, send smarter, <span className="hl">know it arrived.</span>
              </span>
            }
            lede="Each of these is optional and off until you switch it on."
          />
          <Extras />
        </Container>
      </section>

      <ClosingCta />
      <JsonLd data={breadcrumb("Workspace", "/workspace")} />
    </>
  );
}

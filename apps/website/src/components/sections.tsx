import { ArrowUpRight, Server } from "lucide-react";
import { contact, vps } from "@/lib/site";
import { Button, Eyebrow } from "./ui";
import { Reveal } from "./motion";

export function SectionHead({
  eyebrow,
  title,
  lede,
  className = "",
  center = false,
  split = false,
}: {
  eyebrow: string;
  title: React.ReactNode;
  lede?: string;
  className?: string;
  center?: boolean;
  /** Title on the left, supporting sentence on the right. */
  split?: boolean;
}) {
  if (split)
    return (
      <Reveal className={`grid items-end gap-6 lg:grid-cols-[1.25fr_1fr] lg:gap-16 ${className}`}>
        <div>
          <Eyebrow>{eyebrow}</Eyebrow>
          <h2 className="display mt-5 text-[clamp(2.3rem,5.4vw,4.4rem)]">{title}</h2>
        </div>
        {lede && <p className="prose-body text-lg text-muted sm:text-xl lg:pb-2">{lede}</p>}
      </Reveal>
    );
  return (
    <Reveal className={`max-w-[62ch] ${center ? "mx-auto text-center" : ""} ${className}`}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="display mt-5 text-[clamp(2.3rem,5.4vw,4.4rem)]">{title}</h2>
      {lede && <p className="prose-body mt-5 text-lg text-muted sm:text-xl">{lede}</p>}
    </Reveal>
  );
}

/** Points to a VPS provider through the owner's referral link, and says that it is one. */
export function VpsCallout({ className = "" }: { className?: string }) {
  return (
    <Reveal className={`flex flex-col gap-5 rounded-[2rem] border border-line bg-surface p-6 shadow-lift sm:flex-row sm:items-center sm:p-8 ${className}`}>
      <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-sun-tint text-warn">
        <Server className="size-6" aria-hidden />
      </span>
      <div className="flex-1">
        <h3 className="heading text-xl sm:text-2xl">Need a server to run it on?</h3>
        <p className="prose-body mt-1.5 text-muted">
          We suggest a VPS from {vps.name}. This is a referral link, so Rexo may be rewarded if you sign up through
          it. Before you buy any plan, confirm that it allows outgoing mail on port 25.
        </p>
      </div>
      <a
        href={vps.href}
        target="_blank"
        rel="sponsored noopener noreferrer"
        className="group inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-full bg-ink px-6 font-semibold text-bg transition-colors duration-300 hover:bg-brand hover:text-white"
      >
        See {vps.name} VPS plans
        <ArrowUpRight className="size-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden />
      </a>
    </Reveal>
  );
}

/** Closing call to action used on every page: the one deep, saturated moment. */
export function ClosingCta() {
  return (
    <section className="bg-bg p-2 sm:p-3">
      <div className="field-deep relative overflow-hidden rounded-[1.75rem] px-5 py-24 text-center text-white sm:rounded-[2.5rem] sm:py-32">
        <div className="grain pointer-events-none absolute inset-0 opacity-[0.14] mix-blend-overlay" aria-hidden />
        <Reveal className="relative mx-auto flex max-w-[900px] flex-col items-center">
          <h2 className="display text-[clamp(2.8rem,7.5vw,6rem)]">
            Own the address you give everyone.
          </h2>
          <p className="prose-body mt-6 max-w-[50ch] text-lg text-white/85 sm:text-xl">
            Rexo.email is being built in the open. Tell us what you need and we will be in touch.
          </p>
          <div className="mt-9 flex flex-wrap justify-center gap-3">
            <Button href={contact} variant="white">
              Contact us
            </Button>
            <Button href="/self-hosting" variant="outline-white">
              What you need to host it
            </Button>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

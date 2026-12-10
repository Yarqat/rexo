import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { phaseLabel, type Phase } from "@/lib/content";

export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <svg viewBox="0 0 64 64" className="size-7" aria-hidden>
        <rect width="64" height="64" rx="16" fill="var(--brand)" />
        <path d="M13 21h38v24a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3z" fill="#fff" />
        <path d="m13 21 19 15 19-15" fill="none" stroke="var(--brand)" strokeWidth="4" strokeLinejoin="round" />
      </svg>
      <span className="heading text-[1.15rem]">
        Rexo<span className="text-brand-text">.email</span>
      </span>
    </span>
  );
}

type ButtonProps = {
  href: string;
  children: React.ReactNode;
  variant?: "ink" | "brand" | "ghost" | "white" | "outline-white";
  external?: boolean;
  className?: string;
};

const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
  ink: "bg-ink text-bg hover:bg-brand hover:text-white",
  brand: "bg-brand text-white hover:bg-brand-deep",
  ghost: "border border-line-strong bg-surface/60 text-ink backdrop-blur-sm hover:border-ink",
  white: "bg-white text-[#14121f] hover:bg-[#f1efff]",
  "outline-white": "border border-white/50 text-white hover:border-white hover:bg-white/10",
};

export function Button({ href, children, variant = "ink", external, className = "" }: ButtonProps) {
  const cls = `group inline-flex h-12 items-center gap-2 rounded-full px-6 font-semibold transition-colors duration-300 ${variants[variant]} ${className}`;
  const inner = (
    <>
      {children}
      <ArrowUpRight
        className="size-4 transition-transform duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
        aria-hidden
      />
    </>
  );
  return external ? (
    <a href={href} className={cls} target="_blank" rel="noopener noreferrer">
      {inner}
    </a>
  ) : (
    <Link href={href} className={cls}>
      {inner}
    </Link>
  );
}

export function Eyebrow({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={`label inline-flex items-center gap-2.5 text-[0.8rem] text-brand-text ${className}`}>
      <span className="h-px w-8 bg-brand" aria-hidden />
      {children}
    </p>
  );
}

export function PhaseTag({ phase, className = "" }: { phase: Phase; className?: string }) {
  const tone =
    phase === "v1" ? "bg-mint-tint text-mint" : phase === "v2" ? "bg-sky-tint text-sky" : "bg-violet-tint text-violet";
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-semibold ${tone} ${className}`}>
      {phaseLabel[phase]}
    </span>
  );
}

export function Container({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1240px] px-5 sm:px-8 ${className}`}>{children}</div>;
}

/** Shared header for inner pages: the pastel field in a rounded frame, centred title. */
export function PageHero({
  eyebrow,
  title,
  lede,
  children,
}: {
  eyebrow: string;
  title: React.ReactNode;
  lede: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="bg-bg p-2 sm:p-3">
      <div className="field relative overflow-hidden rounded-[1.75rem] pb-16 pt-36 text-center sm:rounded-[2.5rem] sm:pb-24 sm:pt-44">
        <Container className="relative flex flex-col items-center">
          <Eyebrow>{eyebrow}</Eyebrow>
          <h1 className="display mt-6 max-w-[18ch] text-[clamp(2.8rem,7.5vw,6rem)]">{title}</h1>
          <p className="prose-body mt-6 max-w-[58ch] text-lg text-muted sm:text-xl">{lede}</p>
          {children}
        </Container>
      </div>
    </header>
  );
}

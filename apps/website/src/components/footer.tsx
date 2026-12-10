import Link from "next/link";
import { nav, site } from "@/lib/site";
import { Container, Logo } from "./ui";

export function Footer() {
  return (
    <footer className="border-t border-line bg-bg">
      <div className="spectrum h-1" aria-hidden />
      <Container className="grid gap-12 py-16 md:grid-cols-[1.4fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="prose-body mt-5 max-w-[38ch] text-muted">
            A free, open-source email and workspace server you host yourself. {site.stage}: it installs with one
            command today. Try it on a fresh server first.
          </p>
          <p className="mt-5 text-sm text-muted">
            A product by{" "}
            <a href={site.maker.href} target="_blank" rel="noopener" className="font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-brand">
              {site.maker.domain}
            </a>
          </p>
          <ul className="mt-5 flex flex-wrap gap-2" aria-label="Follow the founder">
            {site.social.map((s) => (
              <li key={s.name}>
                <a
                  href={s.href}
                  target="_blank"
                  rel="me noopener noreferrer"
                  className="inline-flex h-9 items-center rounded-full border border-line px-3.5 text-sm font-medium text-ink/85 transition-colors hover:border-brand hover:text-brand-text"
                >
                  {s.name}
                </a>
              </li>
            ))}
          </ul>
        </div>
        <nav aria-label="Footer">
          <p className="label text-xs text-muted">Product</p>
          <ul className="mt-4 grid gap-2.5">
            {nav.map((n) => (
              <li key={n.href}>
                <Link href={n.href} className="font-medium text-ink/85 underline-offset-4 hover:text-brand-text hover:underline">
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div>
          <p className="label text-xs text-muted">Project</p>
          <ul className="mt-4 grid gap-2.5">
            <li>
              <Link href="/open-source" className="font-medium text-ink/85 underline-offset-4 hover:text-brand-text hover:underline">
                Licence: {site.license}
              </Link>
            </li>
            <li>
              <Link href="/#questions" className="font-medium text-ink/85 underline-offset-4 hover:text-brand-text hover:underline">
                Questions
              </Link>
            </li>
            <li>
              <a href={`mailto:${site.supportEmail}`} className="font-medium text-ink/85 underline-offset-4 hover:text-brand-text hover:underline">
                Support: {site.supportEmail}
              </a>
            </li>
            <li>
              {site.github ? (
                <a href={site.github} target="_blank" rel="noopener noreferrer" className="font-medium text-ink/85 underline-offset-4 hover:text-brand-text hover:underline">
                  Source code on GitHub
                </a>
              ) : (
                <span className="text-muted">Source repository opens with the first release</span>
              )}
            </li>
          </ul>
        </div>
      </Container>
      <Container className="flex flex-col gap-2 border-t border-line py-6 text-sm text-muted sm:flex-row sm:justify-between">
        <p>© 2026 {site.maker.name}. Rexo.email is free software. This site uses no trackers.</p>
        <p>Interface images on this site are design previews, not screenshots of a released product.</p>
      </Container>
      {/* Wordmark stretched to the exact page width, so it can never be cut off. */}
      <svg aria-hidden viewBox="0 0 1000 176" className="block w-full select-none font-semibold">
        <defs>
          <linearGradient id="wordmark" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="var(--brand)" />
            <stop offset="1" stopColor="var(--sky)" />
          </linearGradient>
        </defs>
        <text x="14" y="146" fontSize="180" fill="url(#wordmark)" textLength="972" lengthAdjust="spacingAndGlyphs">
          rexo.email
        </text>
      </svg>
    </footer>
  );
}

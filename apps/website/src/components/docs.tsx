import Link from "next/link";
import { ArrowLeft, ArrowRight, Info, TriangleAlert } from "lucide-react";
import { neighbours } from "@/lib/docs";
import { breadcrumb } from "@/lib/seo";
import { site } from "@/lib/site";
import { CopyButton } from "./copy-button";
import { JsonLd } from "./json-ld";

/** One documentation page: title block, body, then previous and next links. */
export function DocPage({
  href,
  title,
  lede,
  planned = false,
  children,
}: {
  href: string;
  title: string;
  lede: string;
  /** Marks pages that describe features the current release does not have yet. */
  planned?: boolean;
  children: React.ReactNode;
}) {
  const { prev, next } = neighbours(href);
  return (
    <article className="min-w-0">
      <p className="label text-xs text-brand-text">Documentation</p>
      <h1 className="display mt-3 text-[clamp(2.2rem,5vw,3.6rem)]">{title}</h1>
      <p className="prose-body mt-4 max-w-[62ch] text-lg text-muted sm:text-xl">{lede}</p>
      {planned && (
        <Callout tone="warn" title="Not in the current release">
          The features on this page are planned for a later release and are not available yet. The page explains how
          they are designed to work; names and details may change before they ship.
        </Callout>
      )}
      <div className="mt-10 grid max-w-[70ch] gap-5">{children}</div>

      <nav aria-label="More documentation" className="mt-16 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
        {prev ? (
          <Link href={prev.href} className="group rounded-2xl border border-line p-5 transition-colors hover:border-brand">
            <span className="flex items-center gap-2 text-sm text-muted">
              <ArrowLeft className="size-4 transition-transform group-hover:-translate-x-1" aria-hidden /> Previous
            </span>
            <span className="heading mt-1 block text-lg">{prev.title}</span>
          </Link>
        ) : (
          <span />
        )}
        {next && (
          <Link href={next.href} className="group rounded-2xl border border-line p-5 text-right transition-colors hover:border-brand">
            <span className="flex items-center justify-end gap-2 text-sm text-muted">
              Next <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" aria-hidden />
            </span>
            <span className="heading mt-1 block text-lg">{next.title}</span>
          </Link>
        )}
      </nav>

      <JsonLd data={breadcrumb(title, href)} />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "TechArticle",
          headline: title,
          description: lede,
          url: `${site.url}${href}`,
          dateModified: site.updated,
          publisher: { "@type": "Organization", name: site.maker.name, url: site.maker.href },
        }}
      />
    </article>
  );
}

export function H2({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="heading mt-8 scroll-mt-28 text-2xl sm:text-[1.7rem]">
      {children}
    </h2>
  );
}

export function P({ children }: { children: React.ReactNode }) {
  return <p className="prose-body text-[1.05rem] text-ink/85">{children}</p>;
}

export function List({ items, ordered = false }: { items: React.ReactNode[]; ordered?: boolean }) {
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag className={`prose-body grid gap-2 pl-5 text-[1.05rem] text-ink/85 ${ordered ? "list-decimal" : "list-disc"} marker:text-brand-text`}>
      {items.map((it, i) => (
        <li key={i} className="pl-1">
          {it}
        </li>
      ))}
    </Tag>
  );
}

export function Callout({
  tone = "info",
  title,
  children,
}: {
  tone?: "info" | "warn";
  title: string;
  children: React.ReactNode;
}) {
  const warn = tone === "warn";
  const Icon = warn ? TriangleAlert : Info;
  return (
    <aside className={`mt-6 flex max-w-[70ch] gap-3 rounded-2xl p-4 sm:p-5 ${warn ? "bg-sun-tint" : "bg-brand-tint"}`}>
      <Icon className={`mt-0.5 size-5 shrink-0 ${warn ? "text-warn" : "text-brand-text"}`} aria-hidden />
      <div>
        <p className="heading">{title}</p>
        <p className="prose-body mt-1 text-ink/80">{children}</p>
      </div>
    </aside>
  );
}

/**
 * A block of code or terminal text. `copy` adds a copy button; pass `true` to
 * copy the block as shown, or a string to copy something else (for example
 * the command without its comment lines).
 */
export function Code({ label, copy, children }: { label?: string; copy?: boolean | string; children: string }) {
  const copyText = copy === true ? children : typeof copy === "string" ? copy : null;
  return (
    <figure className="overflow-hidden rounded-2xl bg-[#0f1626] text-white">
      {(label || copyText) && (
        <figcaption className="flex items-center gap-3 border-b border-white/10 px-4 py-1.5">
          <span className="label py-1 text-[0.65rem] text-white/60">{label}</span>
          {copyText && <CopyButton text={copyText} className="ml-auto" />}
        </figcaption>
      )}
      <pre className="overflow-x-auto p-4 font-mono text-[0.82rem] leading-relaxed">
        <code>{children}</code>
      </pre>
    </figure>
  );
}

/** A smaller heading inside a section, used for one endpoint or one command. */
export function H3({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <h3 id={id} className="heading mt-4 scroll-mt-28 text-lg sm:text-xl">
      {children}
    </h3>
  );
}

/** Marks something that is not in this release, so it is never read as available. */
export function Later({ children = "Later release" }: { children?: React.ReactNode }) {
  return (
    <span className="label ml-1 inline-block rounded-full bg-sun-tint px-2 py-0.5 align-middle text-[0.62rem] text-warn">
      {children}
    </span>
  );
}

/** The links between pages, styled the same everywhere in the docs. */
export function A({ href, children }: { href: string; children: React.ReactNode }) {
  const external = /^(https?:|mailto:)/.test(href);
  const cls = "font-semibold text-brand-text underline underline-offset-4";
  if (external) {
    return (
      <a className={cls} href={href} {...(href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
        {children}
      </a>
    );
  }
  return (
    <Link className={cls} href={href}>
      {children}
    </Link>
  );
}

export function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-line">
      <table className="w-full min-w-[480px] text-left text-[0.95rem]">
        <thead>
          <tr className="label bg-blush text-[0.68rem] text-muted">
            {head.map((h) => (
              <th key={h} scope="col" className="px-4 py-3">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line align-top">
              {r.map((c, j) => (
                <td key={j} className={`px-4 py-3 ${j === 0 ? "font-semibold" : "text-ink/80"}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Mono({ children }: { children: React.ReactNode }) {
  return <code className="rounded-md bg-blush px-1.5 py-0.5 font-mono text-[0.88em]">{children}</code>;
}

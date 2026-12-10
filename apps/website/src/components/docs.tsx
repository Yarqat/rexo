import Link from "next/link";
import { ArrowLeft, ArrowRight, Info, TriangleAlert } from "lucide-react";
import { neighbours } from "@/lib/docs";
import { breadcrumb } from "@/lib/seo";
import { site } from "@/lib/site";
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
  /** Marks pages that describe behaviour the software does not have yet. */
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
        <Callout tone="warn" title="This describes planned behaviour">
          Rexo.email is pre-release. This page explains how the feature is designed to work. Names and details may
          change before the first release.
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

export function Code({ label, children }: { label?: string; children: string }) {
  return (
    <figure className="overflow-hidden rounded-2xl bg-[#0f1626] text-white">
      {label && <figcaption className="label border-b border-white/10 px-4 py-2.5 text-[0.65rem] text-white/60">{label}</figcaption>}
      <pre className="overflow-x-auto p-4 font-mono text-[0.82rem] leading-relaxed">
        <code>{children}</code>
      </pre>
    </figure>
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

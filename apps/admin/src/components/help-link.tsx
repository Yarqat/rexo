import { ExternalLink } from "lucide-react";
import { cx } from "@/lib/cx";

/**
 * The one link the panel shows next to something that is off, failing or
 * blocked: it opens the matching section of the guide on rexo.email in a new
 * tab. Build `href` with helpUrl() or dnsRecordHelpUrl() from @/lib/help.
 */
export function HowToFix({ href, label = "How to fix", className }: { href: string; label?: string; className?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cx("inline-flex items-center gap-1 whitespace-nowrap text-[0.8125rem] font-semibold text-brand-text underline underline-offset-2 hover:no-underline", className)}
    >
      {label}
      <ExternalLink className="size-3.5 shrink-0" aria-hidden />
      <span className="sr-only">(opens the Rexo guide in a new tab)</span>
    </a>
  );
}

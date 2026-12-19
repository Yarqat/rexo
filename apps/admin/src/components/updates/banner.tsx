"use client";

import { CircleArrowUp, ExternalLink, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { api } from "@/lib/api";
import { useQuery, useStored } from "@/lib/hooks";
import { isOwner } from "@/lib/permissions";
import { changelogUrl } from "@/lib/help";
import { BANNER_DISMISS_KEY, bannerText, dismissValue, showBanner } from "@/lib/updates";
import { useMe } from "../auth";
import { IconButton, LinkButton } from "../ui";

/**
 * At the top of every page, for the server owner, when a newer Rexo is out.
 * Hidden for 24 hours when dismissed, and on the Updates page itself.
 */
export function UpdateBanner() {
  const me = useMe();
  const owner = isOwner(me.roles);
  const pathname = usePathname();
  const version = useQuery(owner ? "system-version" : null, () => api.system.version());
  const [stored, setStored] = useStored(BANNER_DISMISS_KEY, "");
  const data = version.data;
  if (!owner || pathname === "/updates" || !data || !showBanner(data, stored)) return null;

  return (
    <div role="status" className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-sun/40 bg-sun-tint px-4 py-3">
      <span className="flex min-w-0 flex-1 items-start gap-3">
        <CircleArrowUp className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
        <span className="min-w-0 text-[0.95rem] font-medium">{bannerText(data)}</span>
      </span>
      <span className="flex flex-wrap items-center gap-2">
        <a
          href={changelogUrl(data.latestVersion)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-semibold text-ink hover:bg-surface"
        >
          See what&apos;s new
          <ExternalLink className="size-3.5" aria-hidden />
          <span className="sr-only">(opens the changelog on rexo.email in a new tab)</span>
        </a>
        <LinkButton href="/updates?confirm=1" size="sm">
          Update now
        </LinkButton>
        <IconButton icon={X} label="Hide for 24 hours" onClick={() => data.latest && setStored(dismissValue(data.latest))} />
      </span>
    </div>
  );
}

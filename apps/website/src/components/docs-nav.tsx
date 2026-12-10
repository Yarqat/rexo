"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { docs } from "@/lib/docs";

/** Documentation sidebar. A scrolling strip of links on a phone, a sticky column on wide screens. */
export function DocsNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Documentation" className="lg:sticky lg:top-28 lg:self-start">
      <div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-2 lg:mx-0 lg:block lg:overflow-visible lg:px-0 lg:pb-0">
        {docs.map((g) => (
          <div key={g.group} className="flex shrink-0 gap-2 lg:mb-7 lg:block">
            <p className="label hidden text-[0.68rem] text-muted lg:mb-2 lg:block">{g.group}</p>
            <ul className="flex gap-2 lg:block">
              {g.pages.map((p) => {
                const on = pathname === p.href;
                return (
                  <li key={p.href}>
                    <Link
                      href={p.href}
                      aria-current={on ? "page" : undefined}
                      className={`block whitespace-nowrap rounded-full border px-3.5 py-2 text-sm font-medium transition-colors lg:mb-0.5 lg:rounded-lg lg:border-0 lg:px-3 ${
                        on
                          ? "border-brand bg-brand-tint text-brand-text"
                          : "border-line text-ink/75 hover:bg-blush hover:text-ink"
                      }`}
                    >
                      {p.title}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

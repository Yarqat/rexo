"use client";

import { CalendarDays, Mail, Users, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { cx } from "./ui";

export interface Area {
  id: string;
  label: string;
  /** Where the area starts. Mail is the webmail's home page. */
  href: string;
  icon: LucideIcon;
}

/**
 * The parts of webmail, in the order they appear. Add an area here once its
 * page exists; every entry must lead somewhere that works.
 */
export const AREAS: readonly Area[] = [
  { id: "mail", label: "Mail", href: "/", icon: Mail },
  // --- workspace ---
  { id: "calendar", label: "Calendar", href: "/calendar", icon: CalendarDays },
  { id: "contacts", label: "Contacts", href: "/contacts", icon: Users },
];

/** Compact switcher between webmail's areas, shown at the top of each area's sidebar. */
export function AreaSwitcher({ current, className }: { current: string; className?: string }) {
  return (
    <nav aria-label="Areas" className={className}>
      <ul className="flex gap-1 rounded-full bg-surface/60 p-1 ring-1 ring-line">
        {AREAS.map((area) => {
          const active = area.id === current;
          const Icon = area.icon;
          return (
            <li key={area.id} className="min-w-0 flex-1">
              <Link
                href={area.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex h-8 items-center justify-center gap-1 rounded-full px-1.5 text-[0.78rem] transition-colors",
                  active ? "bg-surface font-semibold text-ink shadow-sm ring-1 ring-line" : "text-muted hover:bg-surface/70 hover:text-ink",
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden />
                <span className="truncate">{area.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

"use client";

import { LogOut, X } from "lucide-react";
import { useEffect, useRef } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, setCsrfToken } from "@/lib/client/api";
import type { SessionInfo } from "@/lib/shared/types";
import { AreaSwitcher } from "../area-switcher";
import { Avatar, cx, ErrorState, IconButton, Spinner, ToastProvider } from "../ui";

/** Loads the session for an area other than Mail and hands it to the area once known. */
export function WorkspaceShell({ loadingLabel, children }: { loadingLabel: string; children: (session: SessionInfo) => React.ReactNode }) {
  return (
    <ToastProvider>
      <SessionGate loadingLabel={loadingLabel}>{children}</SessionGate>
    </ToastProvider>
  );
}

function SessionGate({ loadingLabel, children }: { loadingLabel: string; children: (session: SessionInfo) => React.ReactNode }) {
  const session = useSWR<SessionInfo, ApiError>("/mailapi/session", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  if (session.data) setCsrfToken(session.data.csrf);
  if (session.error && !session.data) {
    return (
      <main className="grid min-h-dvh place-items-center">
        <ErrorState message={session.error.message} onRetry={() => void session.mutate()} />
      </main>
    );
  }
  if (!session.data) {
    return (
      <main className="grid min-h-dvh place-items-center">
        <Spinner label={loadingLabel} />
      </main>
    );
  }
  return <>{children(session.data)}</>;
}

export async function signOut(): Promise<void> {
  try {
    await api("/mailapi/auth/logout", { method: "POST" });
  } catch {
    // Leave anyway; the session expires on its own.
  }
  // A full page load on purpose: it throws away everything held in memory.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/login");
}

/**
 * The left-hand column of the Calendar and Contacts areas: the area
 * switcher, the area's own controls, and the account. On a phone it is a
 * drawer opened from the toolbar.
 */
export function Sidebar({
  area,
  title,
  session,
  open,
  onClose,
  children,
}: {
  area: string;
  title: string;
  session: SessionInfo;
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button, a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const name = session.settings.displayName || session.address;
  return (
    <>
      {open && <div className="fixed inset-0 z-40 bg-[#0a0f1a]/45 lg:hidden" onClick={onClose} aria-hidden />}
      <aside
        ref={panel}
        aria-label={title}
        className={cx(
          "z-50 flex min-h-0 flex-col border-r border-line bg-blush",
          "max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:w-[min(18rem,86vw)] max-lg:shadow-lift max-lg:transition-transform max-lg:duration-200",
          open ? "max-lg:translate-x-0" : "max-lg:invisible max-lg:-translate-x-full",
        )}
      >
        <div className="flex items-center gap-2 px-3 pb-2 pt-3">
          <svg viewBox="0 0 64 64" className="size-7 shrink-0" aria-hidden>
            <rect width="64" height="64" rx="16" fill="var(--brand)" />
            <path d="M13 21h38v24a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3z" fill="#fff" />
            <path d="m13 21 19 15 19-15" fill="none" stroke="var(--brand)" strokeWidth="4" strokeLinejoin="round" />
          </svg>
          <span className="heading text-base">{title}</span>
          <IconButton label="Close menu" onClick={onClose} className="ml-auto lg:hidden">
            <X className="size-4" aria-hidden />
          </IconButton>
        </div>
        <AreaSwitcher current={area} className="px-3 pb-2.5" />
        <div className="pane-scroll min-h-0 flex-1 px-2 pb-2">{children}</div>
        <div className="flex items-center gap-2 border-t border-line px-3 py-2.5">
          <Avatar name={name} seed={session.address} />
          <div className="min-w-0 flex-1 leading-tight">
            {session.settings.displayName && <p className="truncate text-sm font-semibold">{session.settings.displayName}</p>}
            <p className="truncate text-xs text-muted" title={session.address}>
              {session.address}
            </p>
          </div>
          <IconButton label="Sign out" onClick={() => void signOut()}>
            <LogOut className="size-4" aria-hidden />
          </IconButton>
        </div>
      </aside>
    </>
  );
}

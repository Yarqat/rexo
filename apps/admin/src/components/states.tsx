"use client";

import { CloudOff, Lock, RotateCw, SearchX, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ApiError } from "@/lib/api/client";
import type { QueryState } from "@/lib/hooks";
import { Button, Card, IconTile, PageHeader, Spinner, cx, type Tone } from "./ui";

function StateFrame({
  icon,
  tone,
  title,
  children,
  action,
  compact,
  role,
}: {
  icon: LucideIcon;
  tone: Tone;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  compact?: boolean;
  role?: "alert" | "status";
}) {
  return (
    <div role={role} className={cx("flex flex-col items-center px-5 text-center", compact ? "py-8" : "py-14")}>
      <IconTile icon={icon} tone={tone} className="size-12 rounded-2xl" />
      <h2 className="heading mt-4 text-base">{title}</h2>
      {children ? <div className="prose-body mt-1.5 max-w-[46ch] text-sm text-muted">{children}</div> : null}
      {action ? <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** Nothing here yet, with the next step if there is one. */
export function EmptyState({
  icon,
  tone = "brand",
  title,
  children,
  action,
  compact,
}: {
  icon: LucideIcon;
  tone?: Tone;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <StateFrame icon={icon} tone={tone} title={title} action={action} compact={compact}>
      {children}
    </StateFrame>
  );
}

export function NoMatches({ search, onClear }: { search: string; onClear: () => void }) {
  return (
    <StateFrame
      icon={SearchX}
      tone="neutral"
      title="Nothing matches your search"
      compact
      action={
        <Button variant="outline" size="sm" onClick={onClear}>
          Clear search
        </Button>
      }
    >
      No results for “{search}”. Check the spelling or try fewer letters.
    </StateFrame>
  );
}

/** The signed-in account is not allowed to see or do this. */
export function DeniedState({ what, compact }: { what?: string; compact?: boolean }) {
  return (
    <StateFrame icon={Lock} tone="neutral" title="You do not have access to this" compact={compact} role="status">
      {what ?? "Your account is not allowed to open this page."} If you need it, ask the server owner to change your role.
    </StateFrame>
  );
}

/** A failed request: says what happened and offers the way forward. */
export function ErrorState({ error, onRetry, compact }: { error: ApiError; onRetry?: () => void; compact?: boolean }) {
  if (error.isForbidden) return <DeniedState compact={compact} />;
  const offline = error.isUnavailable;
  return (
    <StateFrame
      icon={offline ? CloudOff : TriangleAlert}
      tone={offline ? "warn" : "danger"}
      title={offline ? "Cannot reach the server" : error.isNotFound ? "This could not be found" : "This did not load"}
      compact={compact}
      role="alert"
      action={
        onRetry && !error.isNotFound ? (
          <Button variant="outline" size="sm" icon={RotateCw} onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    >
      {offline
        ? "Check your internet connection. If that is fine, the Rexo services may be starting up or stopped: run “rexo status” on the server."
        : error.message}
      {/* For a fault on the server, the id finds the matching line in "rexo logs api". */}
      {!offline && error.status >= 500 && error.requestId ? (
        <span className="mt-2 block font-mono text-xs">Reference: {error.requestId}</span>
      ) : null}
    </StateFrame>
  );
}

export function LoadingState({ label = "Loading", compact }: { label?: string; compact?: boolean }) {
  return (
    <div role="status" className={cx("flex items-center justify-center gap-2.5 text-sm text-muted", compact ? "py-8" : "py-16")}>
      <Spinner />
      {label}…
    </div>
  );
}

/** Grey bars standing in for rows while a table loads. */
export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="divide-y divide-line">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-4 px-5 py-4">
          <div className="h-3.5 w-2/5 animate-shimmer rounded-full bg-line" />
          <div className="h-3.5 w-1/5 animate-shimmer rounded-full bg-line max-sm:hidden" />
          <div className="ml-auto h-3.5 w-16 animate-shimmer rounded-full bg-line" />
        </div>
      ))}
    </div>
  );
}

/** Renders the right state for a query, and the children once there is data. */
export function QueryView<T>({
  query,
  children,
  loading,
  compact,
}: {
  query: QueryState<T>;
  children: (data: T) => React.ReactNode;
  loading?: React.ReactNode;
  compact?: boolean;
}) {
  if (query.error) return <ErrorState error={query.error} onRetry={query.reload} compact={compact} />;
  if (query.loading || query.data === undefined) return <>{loading ?? <LoadingState compact={compact} />}</>;
  return <>{children(query.data)}</>;
}

/** Fills the screen while the panel works out who is signed in. */
export function FullScreenLoader({ label }: { label: string }) {
  return (
    <div className="grid min-h-dvh place-items-center">
      <title>Rexo.email admin</title>
      <LoadingState label={label} />
    </div>
  );
}

/**
 * A page about one thing (a domain, an organisation). While it loads or if
 * it fails, the title and the way back stay on screen.
 */
export function DetailView<T>({
  query,
  title,
  icon,
  back,
  children,
}: {
  query: QueryState<T>;
  /** Used until the real name is known. */
  title: string;
  icon: LucideIcon;
  back: { href: string; label: string };
  children: (data: T) => React.ReactNode;
}) {
  if (query.data !== undefined && !query.error) return <>{children(query.data)}</>;
  return (
    <>
      <PageHeader icon={icon} title={title} back={back} />
      <Card>{query.error ? <ErrorState error={query.error} onRetry={query.reload} /> : <LoadingState />}</Card>
    </>
  );
}

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Sun, X } from "lucide-react";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { ApiError } from "@/lib/api/client";
import type { Me, Organization } from "@/lib/api/types";
import { useAction, useQuery, useStored } from "@/lib/hooks";
import { marketingOn } from "@/lib/marketing";
import { isActivePath, visibleNav, type NavSection } from "@/lib/nav";
import { ROLE_LABEL, highestRole, isCampaignOnly, isOwner } from "@/lib/permissions";
import { sidebarVersion } from "@/lib/updates";
import { useAuth, useMe } from "./auth";
import { useToast } from "./toast";
import { IconButton, Logo, cx } from "./ui";
import { UpdateBanner } from "./updates/banner";
import { SearchTrigger } from "./palette/trigger";

/* Organisation scope: which organisation the lists are narrowed to. */

interface Scope {
  /** Organisations this administrator may see (first 100). */
  organizations: Organization[];
  /** The chosen organisation, or "" for all of them. */
  organizationId: string;
  setOrganizationId: (id: string) => void;
  orgName: (id: string) => string | undefined;
  /** The list above is still being fetched. */
  organizationsLoading: boolean;
  organizationsError: ApiError | undefined;
  /** Call after creating, renaming or deleting an organisation. */
  reloadOrganizations: () => void;
}

const ScopeContext = createContext<Scope | null>(null);

export function useScope(): Scope {
  const scope = useContext(ScopeContext);
  if (!scope) throw new Error("useScope must be used inside the console shell");
  return scope;
}

/**
 * Someone with campaign access only cannot list organisations; /auth/me names
 * theirs. Only id and name are known, which is all the campaign pages use.
 */
function campaignOrganizations(me: Me): Organization[] {
  return (me.organizations ?? []).map((org) => ({
    id: org.id,
    name: org.name,
    slug: "",
    suspended: false,
    createdAt: "",
    counts: { domains: 0, mailboxes: 0 },
  }));
}

function ScopeProvider({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const campaignOnly = isCampaignOnly(me.roles);
  const orgs = useQuery(campaignOnly ? null : "scope-organizations", () => api.organizations.list({ pageSize: 100 }));
  const [stored, setStored] = useStored("rexo-admin-organization", "");
  const organizations = useMemo(
    () => (campaignOnly ? campaignOrganizations(me) : (orgs.data?.items ?? [])),
    [campaignOnly, me, orgs.data],
  );
  // A saved choice that no longer exists (deleted, or another account) falls back to "all".
  const organizationId = organizations.some((org) => org.id === stored) ? stored : "";
  const { reload, loading, error } = orgs;

  const value = useMemo<Scope>(
    () => ({
      organizations,
      organizationId,
      setOrganizationId: setStored,
      orgName: (id) => organizations.find((org) => org.id === id)?.name,
      organizationsLoading: loading,
      organizationsError: error,
      reloadOrganizations: reload,
    }),
    [organizations, organizationId, setStored, reload, loading, error],
  );
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

function OrganizationSwitcher() {
  const { organizations, organizationId, setOrganizationId } = useScope();
  const me = useMe();
  const id = useId();
  if (organizations.length === 0) return null;

  if (organizations.length === 1 && !isOwner(me.roles)) {
    return (
      <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
        <Building2 className="size-4 shrink-0 text-muted" aria-hidden />
        <span className="truncate">{organizations[0].name}</span>
      </p>
    );
  }
  return (
    <div className="relative min-w-0">
      <label htmlFor={id} className="sr-only">
        Organisation to show
      </label>
      <Building2 className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
      <select
        id={id}
        value={organizationId}
        onChange={(event) => setOrganizationId(event.target.value)}
        className="h-10 w-full max-w-[15rem] truncate rounded-full border border-line-strong bg-surface pl-10 pr-8 text-sm font-medium hover:border-ink/40"
      >
        <option value="">All organisations</option>
        {organizations.map((org) => (
          <option key={org.id} value={org.id}>
            {org.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/* Theme */

function ThemeToggle() {
  // Same attribute and storage key as the website and webmail (contract section 9).
  const toggle = () => {
    const root = document.documentElement;
    const current = root.dataset.theme ?? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = current === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try {
      localStorage.setItem("rexo-theme", next);
    } catch {}
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Switch between light and dark theme"
      title="Switch between light and dark theme"
      className="grid size-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-blush hover:text-ink"
    >
      <Sun className="hidden size-[18px] [[data-theme=dark]_&]:block" aria-hidden />
      <Moon className="size-[18px] [[data-theme=dark]_&]:hidden" aria-hidden />
    </button>
  );
}

/* Navigation */

function NavList({ sections, collapsed, onNavigate }: { sections: NavSection[]; collapsed: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-col gap-5">
      {sections.map((section) => (
        <div key={section.id}>
          {collapsed ? (
            <div className="mx-3 mb-2 h-px bg-line" aria-hidden />
          ) : (
            <p className="label mb-1.5 px-3 text-[0.6875rem] text-muted">{section.label}</p>
          )}
          <ul className="flex flex-col gap-0.5">
            {section.items.map((item) => {
              const active = isActivePath(pathname, item.href);
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    title={collapsed ? item.label : undefined}
                    className={cx(
                      "flex h-10 items-center gap-3 rounded-xl text-sm font-medium transition-colors",
                      collapsed ? "justify-center px-0" : "px-3",
                      active ? "bg-brand-tint text-brand-text" : "text-ink/75 hover:bg-blush hover:text-ink",
                    )}
                  >
                    <Icon className="size-[18px] shrink-0" aria-hidden />
                    <span className={cx(collapsed && "sr-only")}>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** "Rexo 1.0.0". The short commit shows only on hover or focus, and in the tooltip; the full id never. */
function VersionLine() {
  const health = useQuery("health", () => api.health());
  const line = sidebarVersion(health.data);
  if (!line) return null;
  return (
    <p
      className="group nums px-3 text-xs text-muted outline-none"
      title={line.commit ? `Commit ${line.commit}` : undefined}
      tabIndex={line.commit ? 0 : undefined}
    >
      {line.label}
      {line.commit ? (
        <span className="ml-1.5 hidden text-muted/70 group-hover:inline group-focus-visible:inline">
          <span className="sr-only">, commit </span>
          {line.commit}
        </span>
      ) : null}
    </p>
  );
}

/** The phone and tablet menu: a modal panel so focus stays inside it while open. */
function MobileMenu({ open, onClose, sections }: { open: boolean; onClose: () => void; sections: NavSection[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label="Menu"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
      className="m-0 h-dvh max-h-none w-[18rem] max-w-[86vw] border-r border-line bg-surface p-0 text-ink lg:hidden"
    >
      {open ? (
        <div className="flex h-full flex-col overflow-y-auto p-3">
          <div className="mb-4 flex items-center justify-between pl-2">
            <Logo />
            <IconButton icon={X} label="Close menu" onClick={onClose} />
          </div>
          <NavList sections={sections} collapsed={false} onNavigate={onClose} />
          <div className="mt-auto pt-6">
            <VersionLine />
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Sidebar, top bar and the organisation scope around every signed-in page. */
export function Shell({ children }: { children: React.ReactNode }) {
  const me = useMe();
  const { signOut } = useAuth();
  const toast = useToast();
  const [collapsedText, setCollapsed] = useStored("rexo-admin-sidebar", "");
  const collapsed = collapsedText === "collapsed";
  const [menuOpen, setMenuOpen] = useState(false);
  const campaignsOn = marketingOn(me);
  const sections = useMemo(() => visibleNav(me.roles, { campaignsOn }), [me.roles, campaignsOn]);
  const role = highestRole(me.roles);

  const leave = useAction(async () => {
    await signOut();
  });
  const leaveError = leave.error;
  useEffect(() => {
    if (leaveError) toast(`Could not sign out. ${leaveError.message}`, "error");
  }, [leaveError, toast]);

  return (
    <ScopeProvider>
      <div className="min-h-dvh">
        <aside
          className={cx(
            "fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-line bg-surface transition-[width] duration-200 lg:flex",
            collapsed ? "w-[4.5rem]" : "w-60",
          )}
        >
          <div className={cx("flex h-16 shrink-0 items-center", collapsed ? "justify-center" : "px-5")}>
            <Link
              href={isCampaignOnly(me.roles) ? "/campaigns" : "/"}
              aria-label={isCampaignOnly(me.roles) ? "Rexo.email admin, campaigns" : "Rexo.email admin, overview"}
              className="rounded-lg"
            >
              <Logo compact={collapsed} />
            </Link>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-2">
            <NavList sections={sections} collapsed={collapsed} />
          </div>
          <div className={cx("flex shrink-0 items-center border-t border-line py-3", collapsed ? "justify-center" : "justify-between px-2")}>
            {!collapsed ? <VersionLine /> : null}
            <IconButton
              icon={collapsed ? PanelLeftOpen : PanelLeftClose}
              label={collapsed ? "Show menu labels" : "Hide menu labels"}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed(collapsed ? "" : "collapsed")}
            />
          </div>
        </aside>

        <MobileMenu open={menuOpen} onClose={() => setMenuOpen(false)} sections={sections} />

        <div className={cx("flex min-h-dvh flex-col transition-[padding] duration-200", collapsed ? "lg:pl-[4.5rem]" : "lg:pl-60")}>
          <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center gap-2 border-b border-line bg-surface/90 px-3 backdrop-blur-md sm:gap-3 sm:px-6">
            <IconButton icon={Menu} label="Open menu" className="lg:hidden" aria-haspopup="dialog" onClick={() => setMenuOpen(true)} />
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              <OrganizationSwitcher />
              {/* search: the "search anything" box, right of the organisation picker */}
              <SearchTrigger />
            </div>
            <ThemeToggle />
            <Link
              href="/account"
              className="flex min-w-0 items-center gap-2.5 rounded-full py-1 pl-1 pr-1 transition-colors hover:bg-blush sm:pr-3"
              aria-label={`Your account: ${me.admin.name || me.admin.email}`}
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-ink text-xs font-semibold text-bg" aria-hidden>
                {initials(me.admin.name || me.admin.email)}
              </span>
              <span className="min-w-0 max-sm:hidden">
                <span className="block max-w-[11rem] truncate text-sm font-semibold leading-tight">{me.admin.name || me.admin.email}</span>
                {role ? <span className="block text-xs leading-tight text-muted">{ROLE_LABEL[role]}</span> : null}
              </span>
            </Link>
            <IconButton icon={LogOut} label="Sign out" busy={leave.busy} onClick={() => void leave.run()} />
          </header>
          <main id="main" className="mx-auto w-full max-w-[1180px] flex-1 px-4 py-6 sm:px-8 sm:py-9">
            <UpdateBanner />
            {children}
          </main>
        </div>
      </div>
    </ScopeProvider>
  );
}

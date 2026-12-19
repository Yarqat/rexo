"use client";

/**
 * The search window: pages, records, actions and help in one list. Loaded
 * only when first opened (see trigger.tsx). Keyboard: arrows move, Enter
 * opens, Command/Control-Enter opens in a new tab, Escape closes.
 *
 * Accessibility: a modal dialog holding a combobox (the text field) that
 * controls a listbox of grouped options. Focus stays in the field; the
 * highlighted option is announced through aria-activedescendant, and the
 * number of results through a polite live region.
 */

import { CornerDownLeft, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api, toApiError, type ApiError, type SearchResult } from "@/lib/api";
import {
  PANEL_BASE,
  actionItems,
  buildGroups,
  flatten,
  optionDomId,
  pageItems,
  resolveRecent,
  resultsAnnouncement,
  toStoredRecent,
  type PaletteItem,
  type Tone,
} from "@/lib/palette/items";
import { marketingOn, withoutMarketing } from "@/lib/marketing";
import { paletteKey } from "@/lib/palette/keys";
import { highlightParts, type Ranges } from "@/lib/palette/match";
import { loadRecent, pushRecent, saveRecent, type StoredRecent } from "@/lib/palette/recent";
import { modifierLabel } from "@/lib/palette/shortcut";
import { useAuth, useMe } from "../auth";
import { useScope } from "../shell";
import { useToast } from "../toast";
import { Spinner, cx } from "../ui";
import { Kbd } from "./trigger";

/** Records are searched once typing pauses this long. */
const DEBOUNCE_MS = 150;
const MIN_RECORD_QUERY = 2;
const MAX_QUERY = 100;

const TONES: Record<Tone, string> = {
  brand: "bg-brand-tint text-brand-text",
  sky: "bg-sky-tint text-sky",
  violet: "bg-violet-tint text-violet",
  mint: "bg-mint-tint text-mint",
};

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function currentTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "light";
  const set = document.documentElement.dataset.theme;
  if (set === "dark" || set === "light") return set;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Same attribute and storage key as the theme button in the top bar. */
function toggleTheme(): void {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("rexo-theme", next);
  } catch {}
}

function normalize(query: string): string {
  return query.trim().replace(/\s+/g, " ");
}

function Highlighted({ text, ranges }: { text: string; ranges?: Ranges }) {
  if (!ranges?.length) return <>{text}</>;
  return (
    <>
      {highlightParts(text, ranges).map((part, i) =>
        part.hit ? (
          <mark key={i} className="rounded-[3px] bg-transparent font-semibold text-brand-text">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

export default function Palette({ open, onClose, mac }: { open: boolean; onClose: () => void; mac: boolean }) {
  const me = useMe();
  const { signOut } = useAuth();
  const { organizations } = useScope();
  const toast = useToast();
  const router = useRouter();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const listId = useId();

  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [failure, setFailure] = useState<{ query: string; error: ApiError } | null>(null);
  const [stored, setStored] = useState<StoredRecent[]>(() => loadRecent(storage(), me.admin.id));

  const roles = me.roles;
  const dark = currentTheme() === "dark";
  const campaignsOn = marketingOn(me);
  const pages = useMemo(() => pageItems(roles, campaignsOn), [roles, campaignsOn]);
  const actions = useMemo(() => actionItems(roles, dark), [roles, dark]);
  const recent = useMemo(() => withoutMarketing(resolveRecent(stored, [...pages, ...actions]), campaignsOn), [stored, pages, actions, campaignsOn]);
  const showOrganization = organizations.length > 1;

  const q = normalize(query);
  const wantsRecords = q.length >= MIN_RECORD_QUERY;
  const fresh = result !== null && result.query === q;
  const failed = failure !== null && failure.query === q;
  const searching = wantsRecords && !fresh && !failed;
  // While the next answer is on its way, the last one stays on screen so the list does not jump.
  const records = wantsRecords ? (result?.items ?? null) : null;

  const groups = useMemo(
    () => buildGroups({ query: q, pages, actions, records, recent, showOrganization }),
    [q, pages, actions, records, recent, showOrganization],
  );
  const flat = useMemo(() => flatten(groups), [groups]);
  const found = flat.findIndex((entry) => entry.optionId === activeId);
  const activeIndex = flat.length === 0 ? -1 : found === -1 ? 0 : found;
  const active = activeIndex === -1 ? null : flat[activeIndex];

  // Opens and closes the browser's own modal dialog, which keeps the rest of the page out of reach.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      inputRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // One request per pause in typing; a newer query cancels the one before.
  useEffect(() => {
    if (!open || q.length < MIN_RECORD_QUERY) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.search.find(q, { signal: controller.signal }).then(
        (answer) => {
          setResult({ query: q, items: answer.items });
          setFailure(null);
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setFailure({ query: q, error: toApiError(error) });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, open]);

  // Keep the highlighted result in view as the arrow keys move it.
  useEffect(() => {
    if (!active) return;
    document.getElementById(active.optionId)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function remember(item: PaletteItem) {
    if (item.action === "sign-out") return;
    setStored((current) => {
      const next = pushRecent(current, toStoredRecent(item));
      saveRecent(storage(), me.admin.id, next);
      return next;
    });
  }

  function go(href: string, newTab: boolean) {
    if (newTab) {
      window.open(`${PANEL_BASE}${href}`, "_blank", "noopener");
      return;
    }
    // On the same list, the page picks up the new ?q= or ?open= itself (lib/url-params.ts).
    router.push(href);
  }

  async function runAction(item: PaletteItem) {
    switch (item.action) {
      case "theme":
        toggleTheme();
        return;
      case "sign-out":
        try {
          await signOut();
        } catch (error) {
          toast(`Could not sign out. ${toApiError(error).message}`, "error");
        }
        return;
      case "copy-hostname":
        try {
          const { hostname } = await api.search.context();
          await navigator.clipboard.writeText(hostname);
          toast(`Copied ${hostname}.`);
        } catch (error) {
          toast(`Could not copy the hostname. ${toApiError(error).message}`, "error");
        }
        return;
      case "check-updates":
        try {
          const version = await api.system.checkNow();
          toast(version.updateAvailable && version.latest ? `Rexo ${version.latest} is available.` : "Rexo is up to date.");
        } catch (error) {
          toast(`Could not check for updates. ${toApiError(error).message}`, "error");
        }
        router.push("/updates");
        return;
    }
  }

  function choose(item: PaletteItem, newTab: boolean) {
    remember(item);
    onClose();
    if (item.href) go(item.href, newTab);
    else if (item.external) window.open(item.external, "_blank", "noopener,noreferrer");
    else if (item.action) void runAction(item);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    const action = paletteKey(event.nativeEvent, activeIndex, flat.length, mac);
    if (!action) return;
    event.preventDefault();
    if (action.type === "move") setActiveId(flat[action.to]?.optionId ?? null);
    else if (action.type === "open" && active) choose(active.item, action.newTab);
    else if (action.type === "close") onClose();
    // "stay": Tab keeps focus in the field, the only stop in this window.
  }

  const count = flat.length;
  const announcement = q ? resultsAnnouncement(count, searching) : `${count} suggestion${count === 1 ? "" : "s"}.`;

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // A click on the dimmed area lands on the dialog element itself.
        if (event.target === dialogRef.current) onClose();
      }}
      className={cx(
        "m-0 mx-auto mt-3 w-[calc(100%-1.5rem)] max-w-[40rem] bg-transparent p-0 text-ink sm:mt-[12vh]",
        "backdrop:bg-[#0a0f1a]/30 backdrop:backdrop-blur-[3px] open:animate-rise",
      )}
    >
      {open ? (
        <div
          className={cx(
            "flex max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-lift sm:max-h-[min(36rem,76vh)]",
            // Glass where the browser can blur behind it; a solid panel otherwise.
            "supports-[backdrop-filter]:bg-surface/[0.86] supports-[backdrop-filter]:backdrop-blur-2xl supports-[backdrop-filter]:backdrop-saturate-150",
          )}
        >
          <h2 id={titleId} className="sr-only">
            Search
          </h2>
          <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 sm:px-5">
            <Search className="size-5 shrink-0 text-muted" aria-hidden />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded={count > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={active?.optionId}
              aria-label="Search pages, records and actions"
              placeholder="Search pages, mailboxes, domains…"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              enterKeyHint="go"
              maxLength={MAX_QUERY}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveId(null);
              }}
              onKeyDown={onKeyDown}
              // The window itself shows where focus is; the global focus ring (unlayered CSS) would box the field.
              style={{ outline: "none" }}
              className="h-14 min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-muted sm:h-16 sm:text-[1.0625rem]"
            />
            {searching ? <Spinner className="size-4 shrink-0 text-muted" /> : null}
            <button
              type="button"
              onClick={onClose}
              tabIndex={-1}
              aria-label="Close search"
              className="grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-blush hover:text-ink sm:hidden"
            >
              <X className="size-[18px]" aria-hidden />
            </button>
            <Kbd className="max-sm:hidden">Esc</Kbd>
          </div>

          <div id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
            {groups.map((group) => {
              const headingId = `${listId}-${group.id.replace(/[^A-Za-z0-9_-]/g, "-")}`;
              return (
                <div key={group.id} role="group" aria-labelledby={headingId} className="pb-1.5">
                  <div id={headingId} role="presentation" className="label px-3 pb-1.5 pt-2.5 text-[0.6875rem] text-muted">
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    const optionId = optionDomId(group.id, item.key);
                    const selected = active?.optionId === optionId;
                    const Icon = item.icon;
                    return (
                      <div
                        key={item.key}
                        id={optionId}
                        role="option"
                        aria-selected={selected}
                        onPointerMove={() => {
                          if (!selected) setActiveId(optionId);
                        }}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => choose(item, mac ? event.metaKey : event.ctrlKey)}
                        className={cx(
                          "flex min-h-12 cursor-pointer items-center gap-3 rounded-2xl px-3 py-2 transition-colors",
                          selected ? "bg-brand/10" : "hover:bg-blush/70",
                        )}
                      >
                        <span className={cx("grid size-8 shrink-0 place-items-center rounded-xl", TONES[item.tone])} aria-hidden>
                          <Icon className="size-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-ink">
                            <Highlighted text={item.label} ranges={item.ranges} />
                          </span>
                          {item.detail ? <span className="block truncate text-[0.8125rem] text-muted">{item.detail}</span> : null}
                        </span>
                        {item.status ? (
                          <span className="shrink-0 rounded-full border border-line-strong px-2 py-0.5 text-[0.6875rem] font-medium text-muted">
                            {item.status}
                          </span>
                        ) : null}
                        <CornerDownLeft className={cx("size-4 shrink-0 text-brand-text", selected ? "opacity-100" : "opacity-0")} aria-hidden />
                      </div>
                    );
                  })}
                </div>
              );
            })}
            {failed && failure ? (
              <p className="px-3 py-3 text-sm text-muted">
                {failure.error.status === 429
                  ? "Too many searches in a minute. Wait a moment and type again."
                  : `Records could not be searched. ${failure.error.message}`}
              </p>
            ) : null}
            {q.length === 1 ? <p className="px-3 py-3 text-sm text-muted">Type one more character to search records.</p> : null}
          </div>

          <div className="flex shrink-0 items-center gap-4 border-t border-line px-5 py-2.5 text-xs text-muted max-sm:hidden" aria-hidden>
            <span className="flex items-center gap-1.5">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              Move
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>↵</Kbd>
              Open
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>{modifierLabel(mac)}</Kbd>
              <Kbd>↵</Kbd>
              New tab
            </span>
            <span className="ml-auto flex items-center gap-1.5">
              <Kbd>Esc</Kbd>
              Close
            </span>
          </div>

          <p className="sr-only" role="status" aria-live="polite">
            {announcement}
          </p>
        </div>
      ) : null}
    </dialog>
  );
}

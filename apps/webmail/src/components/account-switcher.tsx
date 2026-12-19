"use client";

import { Check, ChevronsUpDown, LogOut, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { ApiError, fetcher } from "@/lib/client/api";
import { addressFromHash, clearLoginHint } from "@/lib/client/login-hint";
import { accountLooks, MAX_ACCOUNTS, type AccountEntry, type AccountLook, type AccountsInfo, type RingStyle } from "@/lib/client/mail-types";
import type { LabelColor } from "@/lib/shared/types";
import { LABEL_TONE } from "./labels";
import { LoginForm } from "./login-form";
import { Avatar, cx, inputClass, isMac, Kbd, Modal, Popover } from "./ui";

export const ACCOUNTS_KEY = "/mailapi/accounts";

/** The signed-in mailboxes. A server without multi-account support answers 404: then there is just this one. */
export function useAccounts(fallback: AccountEntry) {
  // The server's list has no colours: they come from accountLooks, by address.
  const swr = useSWR<AccountsInfo, ApiError>(ACCOUNTS_KEY, fetcher, { refreshInterval: 60_000, revalidateOnFocus: false, shouldRetryOnError: false });
  const items = swr.data?.items?.length ? swr.data.items.slice(0, MAX_ACCOUNTS) : [fallback];
  const active = swr.data?.active ?? fallback.address;
  // True once the server has answered either way, so "supported" is final.
  const settled = swr.data !== undefined || swr.error !== undefined;
  return { items, active, supported: !!swr.data, settled, mutate: swr.mutate };
}

/**
 * Acts once on a `#address=...` left by the admin panel's "Open webmail" link.
 * /login sends someone already signed in straight here and the browser keeps
 * the fragment, so: the mailbox in use needs nothing; another signed-in one is
 * switched to; any other is offered in "Add another mailbox", whose sign-in
 * form reads and clears the fragment itself.
 */
function useLoginHint({
  items,
  active,
  supported,
  settled,
  onSwitch,
  onAdd,
}: {
  items: AccountEntry[];
  active: string;
  supported: boolean;
  settled: boolean;
  onSwitch: (address: string) => void;
  onAdd: () => void;
}) {
  // undefined: not read yet; null: nothing (left) to do. Read once, act once, so it can never loop.
  const hint = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (hint.current === undefined) {
      hint.current = addressFromHash(window.location.hash);
      if (!hint.current && window.location.hash.includes("address=")) clearLoginHint();
    }
    const address = hint.current;
    if (!address || !settled) return;
    hint.current = null;
    const match = items.find((a) => a.address.toLowerCase() === address.toLowerCase());
    if (match && match.address === active) return clearLoginHint();
    if (match) {
      clearLoginHint();
      return onSwitch(match.address);
    }
    if (supported && items.length < MAX_ACCOUNTS) return onAdd();
    clearLoginHint();
  }, [items, active, supported, settled, onSwitch, onAdd]);
}

const RING: Record<RingStyle, string> = { solid: "ring-2", double: "ring-2 outline outline-1 outline-offset-[3px]", dashed: "ring-0 outline-2 outline-dashed outline-offset-1" };

/** An account's avatar with its own colour as a ring, so the active mailbox is easy to tell apart. */
export function AccountAvatar({ account, look, className }: { account: AccountEntry; look: AccountLook; className?: string }) {
  const tone = LABEL_TONE[look.color];
  return (
    <span
      className={cx("grid shrink-0 place-items-center rounded-full ring-offset-2 ring-offset-surface", RING[look.ring], tone.ring, className)}
      style={{ outlineColor: `var(--${cssVar(look.color)})` }}
    >
      <Avatar name={account.displayName || account.address} seed={account.address} className="size-full text-[0.65rem]" />
    </span>
  );
}

function cssVar(color: LabelColor): string {
  return color === "blue" ? "brand" : color;
}

/** The colour of the account in use, for a thin accent in the rail and the compose window. */
export function accountAccent(items: AccountEntry[], active: string): string {
  const look = accountLooks(items.map((a) => a.address)).get(active) ?? accountLooks([active]).get(active)!;
  return `var(--${cssVar(look.color)})`;
}

export function AccountSwitcher({
  items,
  active,
  supported,
  settled = true,
  onSwitch,
  onSignOut,
  onAdded,
}: {
  items: AccountEntry[];
  active: string;
  supported: boolean;
  /** Whether the server has said if several mailboxes are supported. */
  settled?: boolean;
  onSwitch: (address: string) => void;
  onSignOut: (address?: string) => void;
  onAdded: (address: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const startAdding = useCallback(() => setAdding(true), []);
  useLoginHint({ items, active, supported, settled, onSwitch, onAdd: startAdding });
  const index = Math.max(0, items.findIndex((a) => a.address === active));
  const current = items[index] ?? items[0]!;
  const looks = accountLooks(items.map((a) => a.address));
  const lookOf = (a: AccountEntry) => looks.get(a.address)!;
  const q = query.trim().toLowerCase();
  const shown = items.map((a, i) => ({ a, i })).filter(({ a }) => !q || `${a.displayName} ${a.address}`.toLowerCase().includes(q));
  const totalUnread = items.reduce((n, a) => (a.address === active ? n : n + (a.unread ?? 0)), 0);

  return (
    <>
      <Popover
        label="Switch mailbox"
        align="left"
        up
        width="w-80"
        trigger={(p) => (
          <button type="button" {...p} className="flex w-full min-w-0 items-center gap-2.5 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-surface/80" title={`Signed in as ${current.address}`}>
            <AccountAvatar account={current} look={lookOf(current)} className="size-8" />
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-semibold">{current.displayName || current.address}</span>
              <span className="block truncate text-xs text-muted">{current.address}</span>
            </span>
            {items.length > 1 && totalUnread > 0 && (
              <span className="rounded-full bg-brand px-1.5 text-[0.68rem] font-semibold tabular-nums text-white" title="Unread in your other mailboxes">
                {totalUnread}
              </span>
            )}
            <ChevronsUpDown className="size-4 shrink-0 text-muted" aria-hidden />
          </button>
        )}
      >
        {(close) => (
          <div className="grid gap-1">
            <p className="px-2.5 pb-0.5 pt-1 text-xs font-semibold text-muted">
              {items.length === 1 ? "Signed in" : `${items.length} mailboxes signed in`}
            </p>
            {items.length > 6 && (
              <div className="relative px-1 pb-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
                <input data-autofocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a mailbox" aria-label="Find a mailbox" className={cx(inputClass, "h-8 pl-8 text-sm")} />
              </div>
            )}
            <ul className="pane-scroll grid max-h-[min(22rem,50dvh)] gap-0.5" aria-label="Mailboxes">
              {shown.length === 0 && <li className="px-2.5 py-2 text-sm text-muted">No mailbox matches.</li>}
              {shown.map(({ a, i }) => (
                <li key={a.address}>
                  <button
                    type="button"
                    aria-current={a.address === active ? "true" : undefined}
                    onClick={() => {
                      close();
                      if (a.address !== active) onSwitch(a.address);
                    }}
                    className={cx("flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-blush", a.address === active && "bg-blush")}
                  >
                    <AccountAvatar account={a} look={lookOf(a)} className="size-7" />
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate text-sm font-medium">{a.displayName || a.address}</span>
                      <span className="block truncate text-xs text-muted">{a.address}</span>
                    </span>
                    {a.unread === null ? (
                      <span className="skeleton h-3.5 w-5" aria-label="Unread count loading" />
                    ) : a.unread > 0 ? (
                      <span className="text-xs font-semibold tabular-nums text-brand-text">
                        {a.unread}
                        <span className="sr-only"> unread</span>
                      </span>
                    ) : null}
                    {a.address === active ? <Check className="size-4 text-brand" aria-label="In use" /> : i < 9 ? <Kbd className="max-md:hidden">{`${isMac() ? "⌘" : "Ctrl "}${i + 1}`}</Kbd> : null}
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-1 grid gap-0.5 border-t border-line pt-1">
              {supported && items.length < MAX_ACCOUNTS && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    setAdding(true);
                  }}
                  className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-blush"
                >
                  <Plus className="size-4 text-muted" aria-hidden /> Add another mailbox
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  close();
                  onSignOut(supported ? active : undefined);
                }}
                className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-blush"
              >
                <LogOut className="size-4 text-muted" aria-hidden /> {supported ? "Sign out of this mailbox" : "Sign out"}
              </button>
              {supported && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    onSignOut();
                  }}
                  className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm text-muted hover:bg-blush hover:text-ink"
                >
                  <LogOut className="size-4" aria-hidden /> Sign out of all
                </button>
              )}
            </div>
          </div>
        )}
      </Popover>

      <Modal open={adding} onClose={() => setAdding(false)} title="Add another mailbox">
        <p className="text-sm text-muted">Sign in to another mailbox to switch between them without signing out. Each one keeps its own password and passkey.</p>
        <LoginForm
          expired={false}
          mode="add"
          onAdded={(address) => {
            setAdding(false);
            onAdded(address);
          }}
        />
      </Modal>
    </>
  );
}

"use client";

import { Trash2, UserPlus } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher } from "@/lib/client/api";
import type { Delegate } from "@/lib/shared/sharing";
import { Button, ConfirmDialog, cx, ErrorState, Field, InlineError, inputClass, Spinner } from "../ui";

const KEY = "/mailapi/sharing/delegates";

function toApiError(err: unknown): ApiError {
  return err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again.");
}

function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className={cx("flex cursor-pointer items-start gap-2.5 text-sm", disabled && "cursor-not-allowed opacity-60")}>
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="grid">
        <span className="font-semibold">{label}</span>
        <span className="text-xs text-muted">{hint}</span>
      </span>
    </label>
  );
}

const READ_HINT = "Open your mailbox, read your mail and mark it read or starred.";
const SEND_HINT = "Send from your address. Recipients see that it was sent by them on your behalf.";

/**
 * Letting colleagues in the same organisation read this mailbox or send on
 * its behalf. Every change is saved straight away; the mail server picks it
 * up within about a minute, without anyone signing out.
 */
export function DelegationSection({ address }: { address: string }) {
  const list = useSWR<{ items: Delegate[] }, ApiError>(KEY, fetcher, { shouldRetryOnError: false, revalidateOnFocus: false });
  const [newAddress, setNewAddress] = useState("");
  const [read, setRead] = useState(true);
  const [send, setSend] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<ApiError | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState("");
  const [removing, setRemoving] = useState<Delegate | null>(null);

  async function add() {
    setAdding(true);
    setAddError(null);
    try {
      await api(KEY, { method: "POST", body: { address: newAddress, read, sendOnBehalf: send } });
      setNewAddress("");
      setRead(true);
      setSend(false);
      await list.mutate();
    } catch (err) {
      setAddError(toApiError(err));
    } finally {
      setAdding(false);
    }
  }

  async function change(delegate: Delegate, patch: { read?: boolean; sendOnBehalf?: boolean }) {
    const next = { read: patch.read ?? delegate.read, sendOnBehalf: patch.sendOnBehalf ?? delegate.sendOnBehalf };
    if (!next.read && !next.sendOnBehalf) {
      // Nothing left to allow: that is removing the person, which is asked about first.
      setRemoving(delegate);
      return;
    }
    setRowBusy(delegate.mailboxId);
    setRowError("");
    try {
      await api(`${KEY}/${delegate.mailboxId}`, { method: "PATCH", body: patch });
      await list.mutate();
    } catch (err) {
      setRowError(toApiError(err).message);
    } finally {
      setRowBusy(null);
    }
  }

  async function remove(delegate: Delegate) {
    setRowBusy(delegate.mailboxId);
    setRowError("");
    try {
      await api(`${KEY}/${delegate.mailboxId}`, { method: "DELETE" });
      await list.mutate();
    } catch (err) {
      setRowError(toApiError(err).message);
    } finally {
      setRowBusy(null);
    }
  }

  const items = list.data?.items ?? [];
  const canAdd = newAddress.trim().length > 3 && (read || send);

  return (
    <section className="grid gap-4" aria-labelledby="settings-delegation">
      <div>
        <h3 id="settings-delegation" className="label text-[0.7rem] text-muted">
          Delegation
        </h3>
        <p className="prose-body mt-1 text-sm text-muted">
          Let a colleague in your organisation read {address} or send on its behalf, for example while you are away. They use their own password; you can change or remove access at any time.
        </p>
      </div>

      {list.isLoading && !list.data ? (
        <Spinner label="Loading delegates" />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error.message} onRetry={() => void list.mutate()} />
      ) : items.length === 0 ? (
        <p className="text-sm text-muted">Nobody else has access to your mailbox.</p>
      ) : (
        <ul className="grid gap-2">
          {items.map((d) => (
            <li key={d.mailboxId} className="grid gap-3 rounded-2xl border border-line bg-surface p-3">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  {d.displayName && <p className="truncate text-sm font-semibold">{d.displayName}</p>}
                  <p className="truncate text-sm text-muted">{d.address}</p>
                </div>
                <Button variant="ghost" className="!h-9 shrink-0 !px-3" disabled={rowBusy !== null} onClick={() => setRemoving(d)} aria-label={`Remove ${d.address}`}>
                  <Trash2 className="size-4" aria-hidden /> Remove
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <Toggle label="Read my mail" hint={READ_HINT} checked={d.read} disabled={rowBusy !== null} onChange={(v) => void change(d, { read: v })} />
                <Toggle label="Send on my behalf" hint={SEND_HINT} checked={d.sendOnBehalf} disabled={rowBusy !== null} onChange={(v) => void change(d, { sendOnBehalf: v })} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <InlineError>{rowError}</InlineError>

      <div className="grid gap-3 rounded-2xl border border-dashed border-line-strong p-3">
        <Field label="Give someone access" hint="Their full address. They must have a mailbox in your organisation." error={addError?.fields.address}>
          {(p) => (
            <input
              {...p}
              value={newAddress}
              onChange={(e) => setNewAddress(e.target.value)}
              placeholder="name@example.org"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="email"
              className={inputClass}
            />
          )}
        </Field>
        <div className="grid gap-2 sm:grid-cols-2">
          <Toggle label="Read my mail" hint={READ_HINT} checked={read} onChange={setRead} />
          <Toggle label="Send on my behalf" hint={SEND_HINT} checked={send} onChange={setSend} />
        </div>
        {!addError?.fields.address && <InlineError>{addError?.message}</InlineError>}
        <div>
          <Button variant="primary" busy={adding} disabled={!canAdd} onClick={() => void add()}>
            <UserPlus className="size-4" aria-hidden /> Give access
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={removing !== null}
        danger
        title={`Remove ${removing?.address ?? ""}?`}
        confirmLabel="Remove access"
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          const delegate = removing;
          setRemoving(null);
          if (delegate) void remove(delegate);
        }}
      >
        <p>They will no longer be able to read your mailbox or send on its behalf. Messages they already sent are not affected.</p>
      </ConfirmDialog>
    </section>
  );
}

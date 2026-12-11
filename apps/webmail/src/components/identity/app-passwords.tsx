"use client";

import { Check, Copy, KeyRound, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf } from "@/lib/client/api";
import type { AppPassword, AppPasswordList, CreatedAppPassword } from "@/lib/shared/identity";
import { Button, ConfirmDialog, ErrorState, Field, InlineError, inputClass, Spinner } from "../ui";

const PATH = "/mailapi/identity/app-passwords";

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** App passwords: a separate password per mail app, shown once and revocable on its own. */
export function AppPasswordsSection() {
  const { data, error, isLoading, mutate } = useSWR<AppPasswordList, ApiError>(PATH, fetcher, { revalidateOnFocus: false });
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<CreatedAppPassword | null>(null);
  const [revoking, setRevoking] = useState<AppPassword | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState("");

  async function revoke() {
    if (!revoking) return;
    setRevokeBusy(true);
    setRevokeError("");
    try {
      await api(`${PATH}?id=${encodeURIComponent(revoking.id)}`, { method: "DELETE" });
      setRevoking(null);
      if (created?.id === revoking.id) setCreated(null);
      await mutate();
    } catch (err) {
      setRevokeError(messageOf(err));
    } finally {
      setRevokeBusy(false);
    }
  }

  const full = data ? data.items.length >= data.limit : false;

  return (
    <section aria-labelledby="settings-app-passwords" className="grid gap-3">
      <h3 id="settings-app-passwords" className="label text-[0.7rem] text-muted">
        App passwords
      </h3>
      <p className="prose-body text-sm text-muted">
        Give each mail app on your phone or computer its own password instead of the one you use here. If a device is lost, remove its app password and nothing else changes.
      </p>

      {isLoading && <Spinner label="Loading app passwords" />}
      {error && <ErrorState message={error.message} onRetry={() => void mutate()} />}

      {data && (
        <>
          {data.requireAppPasswords && (
            <p className="rounded-xl bg-sun-tint px-3 py-2.5 text-sm">
              Your organisation asks mail apps to use app passwords. Your own password works only here in webmail.
            </p>
          )}

          {created && <NewPassword created={created} onDone={() => setCreated(null)} />}

          {data.items.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line-strong px-3 py-4 text-center text-sm text-muted">You have no app passwords yet.</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {data.items.map((item) => (
                <li key={item.id} className="flex items-center gap-3 px-3 py-2.5">
                  <KeyRound className="size-4 shrink-0 text-muted" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{item.name}</p>
                    <p className="text-xs text-muted">
                      Made {formatDate(item.createdAt)}
                      {item.stoppedReason === "password_changed" && (
                        <span className="text-warn"> · Stopped working because your password was changed</span>
                      )}
                    </p>
                  </div>
                  <Button variant="ghost" className="h-9 px-3" onClick={() => setRevoking(item)} aria-label={`Remove ${item.name}`}>
                    <Trash2 className="size-4" aria-hidden />
                    <span className="hidden sm:inline">Remove</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {adding ? (
            <AddAppPassword
              onCancel={() => setAdding(false)}
              onCreated={async (item) => {
                setAdding(false);
                setCreated(item);
                await mutate();
              }}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => setAdding(true)} disabled={full}>
                <Plus className="size-4" aria-hidden />
                New app password
              </Button>
              {full && <span className="text-xs text-muted">You have the most allowed ({data.limit}). Remove one to make another.</span>}
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={revoking !== null}
        title="Remove this app password?"
        confirmLabel="Remove"
        danger
        busy={revokeBusy}
        onConfirm={() => void revoke()}
        onClose={() => {
          setRevoking(null);
          setRevokeError("");
        }}
      >
        <p>
          Any mail app using <strong className="text-ink">{revoking?.name}</strong> will stop getting and sending mail until you give it a new app password.
        </p>
        {revokeError && (
          <div className="mt-3">
            <InlineError>{revokeError}</InlineError>
          </div>
        )}
      </ConfirmDialog>
    </section>
  );
}

function AddAppPassword({ onCancel, onCreated }: { onCancel: () => void; onCreated: (item: CreatedAppPassword) => Promise<void> }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function create() {
    setError(null);
    if (!name.trim()) {
      setError(new ApiError(400, "invalid_request", "Give it a name.", { name: "Enter a name, like the app or device it is for." }));
      return;
    }
    setBusy(true);
    try {
      const item = await api<CreatedAppPassword>(PATH, { method: "POST", body: { name: name.trim() } });
      await onCreated(item);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    // Not a <form>: this sits inside the settings form, and forms cannot be nested.
    <div className="grid gap-3 rounded-xl border border-line bg-blush/60 p-3">
      <Field label="Name" hint="So you can tell them apart later, for example Phone or Work laptop." error={error?.fields.name}>
        {(p) => (
          <input
            {...p}
            value={name}
            maxLength={60}
            autoFocus
            placeholder="Phone"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void create();
              }
            }}
            className={inputClass}
          />
        )}
      </Field>
      {error && !error.fields.name && <InlineError>{error.message}</InlineError>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" busy={busy} onClick={() => void create()}>
          Make app password
        </Button>
      </div>
    </div>
  );
}

function NewPassword({ created, onDone }: { created: CreatedAppPassword; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div role="status" className="grid gap-2 rounded-xl border border-brand bg-brand-tint p-3">
      <p className="text-sm font-semibold">Your new app password for {created.name}</p>
      <div className="flex items-center gap-2 rounded-lg bg-surface px-3 py-2">
        <code className="min-w-0 flex-1 select-all break-all font-mono text-base tracking-wide">{created.password}</code>
        <button
          type="button"
          aria-label="Copy app password"
          title={copied ? "Copied" : "Copy"}
          onClick={() => {
            void navigator.clipboard?.writeText(created.password).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-blush hover:text-ink"
        >
          {copied ? <Check className="size-4 text-pass" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        </button>
        <span className="sr-only" aria-live="polite">
          {copied ? "Copied" : ""}
        </span>
      </div>
      <p className="prose-body text-xs text-muted">
        Type it into your mail app instead of your password, exactly as shown, dashes included. Your username stays your email address. You will not see this password again.
      </p>
      <div className="flex justify-end">
        <Button variant="primary" className="h-9" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

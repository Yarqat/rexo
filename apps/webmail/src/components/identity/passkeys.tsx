"use client";

import { Fingerprint, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf } from "@/lib/client/api";
import { createPasskey, PasskeyError, passkeysSupported } from "@/lib/client/passkeys";
import type { Passkey, PasskeyList } from "@/lib/shared/identity";
import { Button, ErrorState, Field, InlineError, inputClass, Modal, Spinner } from "../ui";

const PATH = "/mailapi/identity/passkeys";

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Passkeys as a second sign-in step for webmail. After the password, webmail
 * asks for one of these; the password alone is no longer enough here.
 */
export function PasskeysSection() {
  const { data, error, isLoading, mutate } = useSWR<PasskeyList, ApiError>(PATH, fetcher, { revalidateOnFocus: false });
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const supported = passkeysSupported();

  return (
    <section aria-labelledby="settings-passkeys" className="grid gap-3">
      <h3 id="settings-passkeys" className="label text-[0.7rem] text-muted">
        Passkeys
      </h3>
      <p className="prose-body text-sm text-muted">
        With a passkey, signing in to webmail takes your password and then your fingerprint, face or device PIN, so a stolen password alone cannot open your mail here. Add one on each phone or computer you use.
      </p>

      {isLoading && <Spinner label="Loading passkeys" />}
      {error && <ErrorState message={error.message} onRetry={() => void mutate()} />}

      {data && (
        <>
          {data.items.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line-strong px-3 py-4 text-center text-sm text-muted">You have no passkeys yet. Signing in needs only your password.</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {data.items.map((item) => (
                <li key={item.id} className="flex items-center gap-3 px-3 py-2.5">
                  <Fingerprint className="size-4 shrink-0 text-muted" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{item.name}</p>
                    <p className="text-xs text-muted">
                      Added {formatDate(item.createdAt)}
                      {item.lastUsedAt ? ` · Last used ${formatDate(item.lastUsedAt)}` : " · Not used yet"}
                    </p>
                  </div>
                  <Button variant="ghost" className="h-9 px-3" onClick={() => setRemoving(item)} aria-label={`Remove ${item.name}`}>
                    <Trash2 className="size-4" aria-hidden />
                    <span className="hidden sm:inline">Remove</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {!supported ? (
            <p className="text-sm text-muted">This browser cannot create passkeys. Open webmail in a recent browser on your phone or computer to add one.</p>
          ) : adding ? (
            <AddPasskey
              onCancel={() => setAdding(false)}
              onAdded={async () => {
                setAdding(false);
                await mutate();
              }}
            />
          ) : (
            <div>
              <Button onClick={() => setAdding(true)}>
                <Plus className="size-4" aria-hidden />
                Add a passkey
              </Button>
            </div>
          )}
        </>
      )}

      {removing && (
        <RemovePasskey
          passkey={removing}
          lastOne={data?.items.length === 1}
          onClose={() => setRemoving(null)}
          onRemoved={async () => {
            setRemoving(null);
            await mutate();
          }}
        />
      )}
    </section>
  );
}

function AddPasskey({ onCancel, onAdded }: { onCancel: () => void; onAdded: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState("");

  async function add() {
    setError("");
    setFieldError("");
    if (!name.trim()) {
      setFieldError("Enter a name, like the device this passkey is on.");
      return;
    }
    setBusy(true);
    try {
      const options = await api<Record<string, unknown>>(`${PATH}/options`, { method: "POST", body: {} });
      const response = await createPasskey(options);
      await api(PATH, { method: "POST", body: { name: name.trim(), response } });
      await onAdded();
    } catch (err) {
      if (err instanceof PasskeyError) setError(err.message);
      else if (err instanceof ApiError && err.fields.name) setFieldError(err.fields.name);
      else setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    // Not a <form>: this sits inside the settings form, and forms cannot be nested.
    <div className="grid gap-3 rounded-xl border border-line bg-blush/60 p-3">
      <Field label="Name" hint="Which device this passkey is on, for example Phone or Office computer." error={fieldError}>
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
                void add();
              }
            }}
            className={inputClass}
          />
        )}
      </Field>
      <InlineError>{error}</InlineError>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" busy={busy} onClick={() => void add()}>
          {busy ? "Waiting for your device" : "Add passkey"}
        </Button>
      </div>
    </div>
  );
}

function RemovePasskey({ passkey, lastOne, onClose, onRemoved }: { passkey: Passkey; lastOne: boolean; onClose: () => void; onRemoved: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function remove() {
    setError(null);
    if (!password) {
      setError(new ApiError(400, "invalid_request", "Enter your password to confirm.", { password: "Enter your password." }));
      return;
    }
    setBusy(true);
    try {
      await api(PATH, { method: "DELETE", body: { id: passkey.id, password } });
      await onRemoved();
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Remove this passkey?"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" busy={busy} onClick={() => void remove()}>
            Remove passkey
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <p className="prose-body text-sm text-muted">
          <strong className="text-ink">{passkey.name}</strong> will no longer be accepted when you sign in.
          {lastOne && " It is your only passkey, so signing in will need just your password again."}
        </p>
        <Field label="Your password" error={error?.fields.password}>
          {(p) => (
            <input
              {...p}
              type="password"
              autoComplete="current-password"
              value={password}
              autoFocus
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void remove();
                }
              }}
              className={inputClass}
            />
          )}
        </Field>
        {error && !error.fields.password && <InlineError>{error.message}</InlineError>}
      </div>
    </Modal>
  );
}

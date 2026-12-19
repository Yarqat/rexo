"use client";

import { useId, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import type { EncryptionStatus } from "@/lib/shared/encryption";
import { Button, Field, InlineError, inputClass } from "../ui";

function asApiError(err: unknown): ApiError {
  return err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again.");
}

/**
 * After an administrator reset the password: the recovery key opens the
 * encrypted mail again. Without one, the person can start over with new
 * keys, knowingly leaving the old encrypted mail unreadable.
 */
export function UnlockPanel({
  onUnlocked,
  onNewRecoveryKey,
  onLater,
}: {
  onUnlocked: (status: EncryptionStatus) => void;
  /** Starting over made a new recovery key, which must be shown and saved. */
  onNewRecoveryKey: (recoveryKey: string) => void;
  onLater?: () => void;
}) {
  const [mode, setMode] = useState<"recover" | "start-over">("recover");
  return mode === "recover" ? (
    <RecoverForm onUnlocked={onUnlocked} onNoKey={() => setMode("start-over")} onLater={onLater} />
  ) : (
    <StartOverForm onBack={() => setMode("recover")} onNewRecoveryKey={onNewRecoveryKey} />
  );
}

function RecoverForm({ onUnlocked, onNoKey, onLater }: { onUnlocked: (status: EncryptionStatus) => void; onNoKey: () => void; onLater?: () => void }) {
  const [recoveryKey, setRecoveryKey] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onUnlocked(await api<EncryptionStatus>("/mailapi/encryption/recover", { method: "POST", body: { recoveryKey, password } }));
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
      <p className="prose-body text-sm text-muted">
        Your password was reset by an administrator. Mail stored encrypted on this server stays locked until you enter the recovery key
        you saved when encrypted storage was set up. Mail that is not encrypted can still be read meanwhile.
      </p>
      <Field label="Recovery key" hint="24 letters and numbers, like ABCD-EFGH-JKMN-PQRS-TVWX-YZ23." error={error?.fields.recoveryKey}>
        {(p) => (
          <input
            {...p}
            value={recoveryKey}
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="characters"
            onChange={(e) => setRecoveryKey(e.target.value)}
            className={`${inputClass} font-mono tracking-wider`}
          />
        )}
      </Field>
      <Field label="Your current password" hint="The password you signed in with just now." error={error?.fields.password}>
        {(p) => <input {...p} type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} className={inputClass} />}
      </Field>
      {error && Object.keys(error.fields).length === 0 && <InlineError>{error.message}</InlineError>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={onNoKey} className="text-sm font-semibold text-brand-text underline-offset-2 hover:underline">
          I do not have my recovery key
        </button>
        <div className="flex gap-2">
          {onLater && (
            <Button variant="ghost" onClick={onLater}>
              Not now
            </Button>
          )}
          <Button variant="primary" type="submit" busy={busy} disabled={!recoveryKey.trim() || !password}>
            Unlock my mail
          </Button>
        </div>
      </div>
    </form>
  );
}

function StartOverForm({ onBack, onNewRecoveryKey }: { onBack: () => void; onNewRecoveryKey: (recoveryKey: string) => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const checkId = useId();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ recoveryKey: string | null; foldersNotRenewed: string[] }>("/mailapi/encryption/start-over", {
        method: "POST",
        body: { password, confirm },
      });
      setProblems(result.foldersNotRenewed);
      if (result.recoveryKey) onNewRecoveryKey(result.recoveryKey);
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
      <p className="prose-body text-sm text-muted">
        Without your recovery key, the mail stored encrypted so far cannot be read by you, your administrator or anyone else. Starting over
        makes new keys so that new mail can be read again. The old encrypted mail stays on the server, still unreadable, in case you find
        your recovery key later: it cannot open mail encrypted with the new keys, though.
      </p>
      <p className="prose-body rounded-xl bg-sun-tint px-3 py-2.5 text-sm">
        Mail apps that use app passwords will need new app passwords afterwards.
      </p>
      <label htmlFor={checkId} className="flex items-start gap-3 rounded-xl border border-line px-3 py-3 text-sm">
        <input id={checkId} type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span>I understand that my mail encrypted with the old keys stays unreadable.</span>
      </label>
      {error?.fields.confirm && <InlineError>{error.fields.confirm}</InlineError>}
      <Field label="Your current password" error={error?.fields.password}>
        {(p) => <input {...p} type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} className={inputClass} />}
      </Field>
      {error && Object.keys(error.fields).length === 0 && <InlineError>{error.message}</InlineError>}
      {problems.length > 0 && <InlineError>These folders kept their old keys: {problems.join(", ")}. Tell your administrator.</InlineError>}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button variant="danger" type="submit" busy={busy} disabled={!confirm || !password}>
          Start over with new keys
        </Button>
      </div>
    </form>
  );
}

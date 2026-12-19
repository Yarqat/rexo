"use client";

import { Check, Copy, Download } from "lucide-react";
import { useId, useState } from "react";
import { api, messageOf } from "@/lib/client/api";
import { recoveryKeyFile, recoveryKeyFileName, type EncryptionStatus } from "@/lib/shared/encryption";
import { Button, InlineError } from "../ui";

/**
 * Shows a recovery key once: copy it, download it, and confirm it is saved.
 * Webmail forgets the key as soon as the person confirms; the server never
 * keeps it in a form it could read.
 */
export function RecoveryKeyPanel({
  address,
  recoveryKey,
  onConfirmed,
  onLater,
}: {
  address: string;
  recoveryKey: string;
  onConfirmed: (status: EncryptionStatus) => void;
  /** Leave it for now; it is shown again next time until confirmed. */
  onLater?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const checkId = useId();

  function download() {
    const blob = new Blob([recoveryKeyFile(address, recoveryKey)], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = recoveryKeyFileName(address);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      onConfirmed(await api<EncryptionStatus>("/mailapi/encryption/recovery-key/confirm", { method: "POST", body: {} }));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4">
      <p className="prose-body text-sm text-muted">
        Your mail on this server is stored encrypted with a key that only your password opens. If an administrator ever has to reset your
        password, this recovery key is the only way to read that mail again. Nobody else has it, and it cannot be shown again.
      </p>
      <div className="grid gap-2 rounded-2xl border border-brand bg-brand-tint p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-brand-text">Recovery key for {address}</p>
        <div className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2.5">
          <code data-testid="recovery-key" className="min-w-0 flex-1 select-all break-all font-mono text-base tracking-wider sm:text-lg">
            {recoveryKey}
          </code>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            className="h-9"
            onClick={() => {
              void navigator.clipboard?.writeText(recoveryKey).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? <Check className="size-4 text-pass" aria-hidden /> : <Copy className="size-4" aria-hidden />}
            {copied ? "Copied" : "Copy"}
          </Button>
          <Button className="h-9" onClick={download}>
            <Download className="size-4" aria-hidden />
            Download as a file
          </Button>
          <span className="sr-only" aria-live="polite">
            {copied ? "Recovery key copied" : ""}
          </span>
        </div>
      </div>
      <p className="prose-body text-sm text-muted">
        Keep it in a password manager, or print it and keep it somewhere safe. Do not keep it only in this mailbox: you would need the key
        to read it.
      </p>
      <label htmlFor={checkId} className="flex items-start gap-3 rounded-xl border border-line px-3 py-3 text-sm">
        <input id={checkId} type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span>I saved my recovery key somewhere safe, away from this mailbox.</span>
      </label>
      {error && <InlineError>{error}</InlineError>}
      <div className="flex flex-wrap justify-end gap-2">
        {onLater && (
          <Button variant="ghost" onClick={onLater}>
            Remind me later
          </Button>
        )}
        <Button variant="primary" disabled={!saved} busy={busy} onClick={() => void confirm()}>
          Continue
        </Button>
      </div>
    </div>
  );
}

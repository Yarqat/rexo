"use client";

import { Fingerprint } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { answerPasskey, PasskeyError } from "@/lib/client/passkeys";
import { Button, InlineError } from "../ui";

/**
 * Second step of signing in: the password was right, now one of the
 * mailbox's passkeys. The password itself stays on the server meanwhile.
 */
export function PasskeyStep({
  address,
  options,
  onRestart,
  onDone,
  endpoint = "/mailapi/auth/passkey",
}: {
  address: string;
  options: Record<string, unknown>;
  onRestart: (message?: string) => void;
  onDone?: () => void;
  /** Where the passkey answer goes: sign-in, or adding another mailbox. */
  endpoint?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [canRetry, setCanRetry] = useState(false);
  const started = useRef(false);

  const run = useCallback(async () => {
    setBusy(true);
    setError("");
    setCanRetry(false);
    let response: Record<string, unknown>;
    try {
      response = await answerPasskey(options);
    } catch (err) {
      setBusy(false);
      setError(err instanceof PasskeyError ? err.message : "Your passkey could not be used. Try again.");
      // The server is still waiting, so asking the device again is enough.
      setCanRetry(err instanceof PasskeyError ? err.cancelled : true);
      return;
    }
    try {
      await api(endpoint, { method: "POST", body: { response } });
      if (onDone) {
        onDone();
        return;
      }
      // A full page load, so the mail app starts from a clean state with the new cookie.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    } catch (err) {
      setBusy(false);
      // The waiting sign-in is used up by every answer, right or wrong: start again from the password.
      onRestart(err instanceof ApiError ? err.message : "Something went wrong. Enter your password and try again.");
    }
  }, [options, onRestart, onDone, endpoint]);

  useEffect(() => {
    // Ask the device straight away; browsers allow this right after the click that sent the password.
    if (started.current) return;
    started.current = true;
    void run();
  }, [run]);

  return (
    <div className="mt-5 grid gap-4" aria-live="polite">
      <div className="flex items-start gap-3 rounded-2xl bg-brand-tint p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface text-brand-text">
          <Fingerprint className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="heading text-base">Use your passkey</p>
          <p className="prose-body mt-0.5 break-words text-sm text-muted">
            {address} also needs one of its passkeys. Follow the prompt on your device: fingerprint, face or PIN.
          </p>
        </div>
      </div>
      <InlineError>{error}</InlineError>
      {canRetry && (
        <Button variant="primary" className="h-11 w-full" onClick={() => void run()}>
          Try the passkey again
        </Button>
      )}
      {busy && !error && <p className="text-center text-sm text-muted">Waiting for your device</p>}
      <Button variant="ghost" className="w-full" disabled={busy} onClick={() => onRestart()}>
        Start again with my password
      </Button>
    </div>
  );
}

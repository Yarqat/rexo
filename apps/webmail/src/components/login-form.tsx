"use client";

import { Eye, EyeOff, Info } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { addressFromHash, clearLoginHint } from "@/lib/client/login-hint";
import type { PasskeyRequired } from "@/lib/shared/identity";
import { PasskeyStep } from "./identity/passkey-step";
import { PREVIEW } from "./preview-gate";
import { Button, cx, Field, InlineError, inputClass } from "./ui";

/**
 * Signs in. With `mode: "add"` it signs in to one more mailbox alongside the
 * ones already open (the account switcher's "Add another mailbox"), with the
 * same steps, passkey included.
 */
export function LoginForm({ expired, mode = "sign-in", onAdded }: { expired: boolean; mode?: "sign-in" | "add"; onAdded?: (address: string) => void }) {
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<{ address?: string; password?: string }>({});
  // Set when the password was right and the mailbox also needs one of its passkeys.
  const [passkey, setPasskey] = useState<PasskeyRequired | null>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Opened from the admin panel's "Open webmail": /login#address=... fills in the
  // address and moves on to the password. The fragment is then cleared so a reload does not repeat it.
  // The URL can only be read after hydration, so this is an effect rather than the initial state.
  useEffect(() => {
    const hinted = addressFromHash(window.location.hash);
    if (window.location.hash.includes("address=")) clearLoginHint();
    if (!hinted) return;
    // After the current commit, so the focus wins over the address field's autofocus and over a
    // surrounding dialog (the "Add another mailbox" window) that moves focus when it opens.
    // Not cancelled on clean-up: the fragment is already gone, so a second run (React's
    // development double-run) does not schedule it again.
    window.setTimeout(() => {
      setAddress(hinted);
      passwordRef.current?.focus();
    }, 0);
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const problems: typeof fields = {};
    if (!/^\S+@\S+\.\S+$/.test(address.trim())) problems.address = "Enter your full email address, like you@example.org.";
    if (!password) problems.password = "Enter your password.";
    setFields(problems);
    if (problems.address) return addressRef.current?.focus();
    if (problems.password) return passwordRef.current?.focus();

    setBusy(true);
    try {
      const result = await api<{ address: string } | PasskeyRequired>(mode === "add" ? "/mailapi/accounts/add" : "/mailapi/auth/login", { method: "POST", body: { address: address.trim(), password } });
      if ("passkeyRequired" in result && result.passkeyRequired) {
        setBusy(false);
        setPassword("");
        setPasskey(result);
        return;
      }
      if (mode === "add" && onAdded) {
        onAdded("address" in result && result.address ? result.address : address.trim());
        return;
      }
      // A full page load, so the mail app starts from a clean state with the new cookie.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    } catch (err) {
      setBusy(false);
      setError(
        err instanceof ApiError && err.code === "too_many_accounts"
          ? "You can be signed in to up to 20 mailboxes. Sign out of one first."
          : err instanceof ApiError
            ? err.message
            : "Something went wrong. Try again.",
      );
      if (err instanceof ApiError && err.status === 401) {
        setPassword("");
        passwordRef.current?.focus();
      }
    }
  }

  if (passkey) {
    return (
      <PasskeyStep
        address={address.trim()}
        options={passkey.options}
        endpoint={mode === "add" ? "/mailapi/accounts/add" : undefined}
        onDone={mode === "add" && onAdded ? () => onAdded(address.trim()) : undefined}
        onRestart={(message) => {
          setPasskey(null);
          setError(message ?? "");
          window.setTimeout(() => passwordRef.current?.focus(), 0);
        }}
      />
    );
  }

  return (
    <form onSubmit={submit} noValidate className="mt-5 grid gap-4">
      {PREVIEW && (
        <p className="rounded-xl bg-sun-tint px-3 py-2.5 text-sm text-ink">
          Preview with made-up mail. Sign in with any address at example.org, example.com or example.net and the password{" "}
          <code className="whitespace-nowrap rounded bg-surface px-1 font-mono text-[0.8rem]">rexo-preview</code>.
        </p>
      )}
      {expired && !error && (
        <p role="status" className="flex items-start gap-2 rounded-xl bg-blush px-3 py-2.5 text-sm text-muted">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          You were signed out. Sign in again to continue.
        </p>
      )}
      <Field label="Email address" error={fields.address}>
        {(props) => (
          <input
            {...props}
            ref={addressRef}
            type="email"
            name="address"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            placeholder={mode === "add" ? "another@example.org" : "you@example.org"}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className={inputClass}
          />
        )}
      </Field>
      <Field label="Password" error={fields.password}>
        {(props) => (
          <div className="relative">
            <input
              {...props}
              ref={passwordRef}
              type={show ? "text" : "password"}
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={cx(inputClass, "pr-11")}
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? "Hide password" : "Show password"}
              aria-pressed={show}
              className="absolute right-1 top-1 grid size-8 place-items-center rounded-lg text-muted hover:bg-blush hover:text-ink"
            >
              {show ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
            </button>
          </div>
        )}
      </Field>
      <InlineError>{error}</InlineError>
      <Button type="submit" variant="primary" busy={busy} className="mt-1 h-11 w-full">
        {busy ? "Signing in" : mode === "add" ? "Add mailbox" : "Sign in"}
      </Button>
    </form>
  );
}

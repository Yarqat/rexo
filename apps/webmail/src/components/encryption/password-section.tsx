"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { newPasswordProblem } from "@/lib/shared/encryption";
import { Button, Field, InlineError, inputClass } from "../ui";

/**
 * Settings → Password. The server checks the current password and, with
 * encrypted storage, protects the key to the stored mail with the new one
 * in the same step, so nothing becomes unreadable.
 */
export function PasswordSection() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setDone(false);
    const problem = newPasswordProblem(next, repeat, current);
    if (!current) {
      setError(new ApiError(400, "validation_failed", "Enter your current password.", { currentPassword: "Enter your current password." }));
      return;
    }
    if (problem) {
      setError(new ApiError(400, "validation_failed", problem.message, { [problem.field]: problem.message }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api("/mailapi/account/password", { method: "POST", body: { currentPassword: current, newPassword: next } });
      setCurrent("");
      setNext("");
      setRepeat("");
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
      <Field label="Current password" error={error?.fields.currentPassword}>
        {(p) => <input {...p} type="password" value={current} autoComplete="current-password" onChange={(e) => setCurrent(e.target.value)} className={inputClass} />}
      </Field>
      <Field label="New password" hint="At least 10 characters." error={error?.fields.newPassword}>
        {(p) => <input {...p} type="password" value={next} autoComplete="new-password" onChange={(e) => setNext(e.target.value)} className={inputClass} />}
      </Field>
      <Field label="New password again" error={error?.fields.repeat}>
        {(p) => <input {...p} type="password" value={repeat} autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} className={inputClass} />}
      </Field>
      {error && Object.keys(error.fields).length === 0 && <InlineError>{error.message}</InlineError>}
      {done && (
        <p role="status" className="rounded-xl bg-brand-tint px-3 py-2.5 text-sm">
          Your password was changed. Use it in your mail apps and other browsers from now on. App passwords made before still need to be made
          again.
        </p>
      )}
      <p className="prose-body text-xs text-muted">
        App passwords stop working when you change your password. If your mail is stored encrypted, it stays readable: the key that opens it
        is protected with your new password straight away.
      </p>
      <div>
        <Button variant="primary" type="submit" busy={busy}>
          Change password
        </Button>
      </div>
    </form>
  );
}

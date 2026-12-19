"use client";

import { CircleAlert, CircleCheck, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { AuthCard, AuthFrame } from "@/components/auth-frame";
import { LoadingState } from "@/components/states";
import { Button, FormError, IconTile, LinkButton, Notice, PasswordField } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { ApiError, PasswordResetInfo } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAction } from "@/lib/hooks";
import { RESET_COMMAND, tokenFromHash } from "@/lib/password-reset";
import { checkPassword, collect } from "@/lib/validate";

/**
 * Where a one-time reset link leads. The token is in the address after `#`:
 * it is read once, then taken out of the address bar. Opening the page
 * changes nothing; only choosing the password uses the link up.
 */
export default function ResetPasswordPage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [info, setInfo] = useState<PasswordResetInfo | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [errors, setErrors] = useState<Partial<Record<"password" | "again", string>>>({});
  const [doneFor, setDoneFor] = useState<string | null>(null);
  const reset = useAction(api.auth.resetPassword);

  useEffect(() => {
    const found = tokenFromHash(window.location.hash);
    // Out of the address bar, history and anything shared from this tab.
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    let live = true;
    const lookup = found ? api.auth.checkPasswordReset(found) : Promise.resolve(null);
    lookup.then(
      (value) => {
        if (!live) return;
        setToken(found);
        setInfo(value);
      },
      (caught: unknown) => {
        if (!live) return;
        setToken(found);
        setLoadError(toApiError(caught));
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const submit = async () => {
    if (!token) return;
    const checked = collect({
      password: checkPassword(password),
      again: again === password ? null : "The two passwords do not match.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await reset.run({ token, password });
    if (result.ok) {
      setDoneFor(result.value.email);
      setPassword("");
      setAgain("");
    }
  };

  const linkGone = reset.error?.code === "reset_link_invalid" || loadError?.code === "reset_link_invalid";

  let body: React.ReactNode;
  if (doneFor) {
    body = (
      <div className="flex flex-col gap-5">
        <Notice tone="pass" icon={CircleCheck} title="Your new password is set">
          Sign in as <strong className="break-all">{doneFor}</strong> with it. You were signed out everywhere else.
        </Notice>
        <LinkButton href="/login" size="lg" className="w-full">
          Go to sign in
        </LinkButton>
      </div>
    );
  } else if (token === undefined || (token && !info && !loadError)) {
    body = <LoadingState label="Checking the link" compact />;
  } else if (!token || linkGone) {
    body = (
      <Notice tone="warn" icon={CircleAlert} title="This link has expired or was already used">
        A reset link works once, for 24 hours. Ask your server owner for a new one. If you run the server yourself, run{" "}
        <code className="font-mono">{RESET_COMMAND}</code> on it.
      </Notice>
    );
  } else if (loadError || !info) {
    body = (
      <Notice tone="danger" icon={CircleAlert} title="The link could not be checked">
        {loadError?.message ?? "Try again in a moment."}
      </Notice>
    );
  } else {
    body = (
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="prose-body text-[0.95rem] text-muted">
          For <strong className="break-all text-ink">{info.email}</strong>. This link works once, until {formatDateTime(info.expiresAt)}.
        </p>
        {/* Lets password managers save the new password under the right account. */}
        <input type="email" name="username" autoComplete="username" value={info.email} readOnly hidden />
        <PasswordField
          label="New password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          autoFocus
          canGenerate
          error={errors.password ?? reset.error?.fields.password}
          hint="At least 10 characters."
        />
        <PasswordField label="New password again" value={again} onChange={setAgain} autoComplete="new-password" error={errors.again} />
        <FormError error={reset.error} known={["password"]} />
        <Button type="submit" size="lg" busy={reset.busy} className="w-full">
          Set new password
        </Button>
      </form>
    );
  }

  return (
    <AuthFrame title="Choose a new password">
      <AuthCard>
        <div className="mb-5 flex items-center gap-3">
          <IconTile icon={KeyRound} tone="mint" />
          <h1 className="heading text-lg">Choose a new password</h1>
        </div>
        {body}
      </AuthCard>
    </AuthFrame>
  );
}

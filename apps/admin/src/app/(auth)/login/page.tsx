"use client";

import { useRouter } from "next/navigation";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/auth";
import { AuthCard, AuthFrame } from "@/components/auth-frame";
import { ErrorState, FullScreenLoader } from "@/components/states";
import { Button, FormError, IconTile, PasswordField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import { useAction } from "@/lib/hooks";
import { safeNext } from "@/lib/permissions";
import { checkEmail, checkSecondFactor, collect } from "@/lib/validate";

export default function LoginPage() {
  const router = useRouter();
  const { state, refresh } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<"email" | "password" | "totp", string>>>({});
  const login = useAction(api.auth.login);

  useEffect(() => {
    if (state.status === "needs-setup") router.replace("/setup");
    if (state.status === "signed-in") {
      router.replace(safeNext(new URLSearchParams(window.location.search).get("next")));
    }
  }, [state.status, router]);

  const submit = async () => {
    const checked = collect({
      email: checkEmail(email, "your email address"),
      password: password ? null : "Enter your password.",
      totp: needsCode ? checkSecondFactor(code) : null,
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await login.run({
      email: email.trim().toLowerCase(),
      password,
      totp: needsCode ? code.trim() : undefined,
    });
    if (result.ok) {
      await refresh();
      return;
    }
    if (result.error.code === "mfa_required") {
      // Not a failure: the password was right and the account has two-step sign-in.
      login.reset();
      setNeedsCode(true);
    }
  };

  if (state.status === "error") {
    return (
      <AuthFrame title="Sign in">
        <AuthCard>
          <ErrorState error={state.error} onRetry={() => void refresh()} compact />
        </AuthCard>
      </AuthFrame>
    );
  }
  if (state.status !== "signed-out") return <FullScreenLoader label="Checking your session" />;

  const error = login.error && login.error.code !== "mfa_required" ? login.error : undefined;

  return (
    <AuthFrame title="Sign in">
      <AuthCard>
        {needsCode ? (
          <>
            <IconTile icon={ShieldCheck} tone="mint" />
            <h1 className="heading mt-4 text-2xl">Enter your code</h1>
            <p className="prose-body mt-2 text-[0.95rem] text-muted">
              Open your authenticator app and enter the 6-digit code it shows for this server. If you cannot use the app, enter one of
              your recovery codes instead.
            </p>
          </>
        ) : (
          <>
            <h1 className="heading text-2xl">Sign in</h1>
            <p className="prose-body mt-2 text-[0.95rem] text-muted">Use your administrator account for this mail server.</p>
          </>
        )}

        <form
          noValidate
          className="mt-6 flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {needsCode ? (
            <TextField
              label="Code"
              value={code}
              onChange={setCode}
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              autoFocus
              maxLength={16}
              mono
              error={errors.totp ?? error?.fields.totp}
            />
          ) : (
            <>
              <TextField
                label="Email address"
                type="email"
                value={email}
                onChange={setEmail}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                error={errors.email ?? error?.fields.email}
              />
              <PasswordField
                label="Password"
                value={password}
                onChange={setPassword}
                autoComplete="current-password"
                error={errors.password ?? error?.fields.password}
              />
            </>
          )}
          <FormError error={error} known={["email", "password", "totp"]} />
          <Button type="submit" size="lg" busy={login.busy} className="w-full">
            {needsCode ? "Confirm and sign in" : "Sign in"}
          </Button>
          {needsCode ? (
            <Button
              variant="ghost"
              icon={ArrowLeft}
              onClick={() => {
                setNeedsCode(false);
                setCode("");
                login.reset();
              }}
            >
              Use a different account
            </Button>
          ) : null}
        </form>
      </AuthCard>
      {needsCode ? (
        <p className="prose-body mt-5 text-center text-sm text-muted">
          No app and no recovery codes left? Another administrator can reset two-step sign-in for your account from the
          Administrators page.
        </p>
      ) : null}
    </AuthFrame>
  );
}

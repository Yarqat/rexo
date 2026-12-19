"use client";

import { useRouter } from "next/navigation";
import { ArrowLeft, Building2, KeySquare, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/auth";
import { AuthCard, AuthFrame } from "@/components/auth-frame";
import { HowToFix } from "@/components/help-link";
import { SsoOptions } from "@/components/identity/sso-login";
import { ErrorState, FullScreenLoader } from "@/components/states";
import { Button, CopyButton, FormError, IconTile, Notice, PasswordField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import { type ApiError, type MfaMethod, toApiError } from "@/lib/api/client";
import { useAction, useQuery } from "@/lib/hooks";
import { ssoErrorMessage } from "@/lib/identity";
import { RESET_COMMAND, RESET_HELP_URL } from "@/lib/password-reset";
import { passkeysSupported, signWithPasskey } from "@/lib/passkeys";
import { safeNext } from "@/lib/permissions";
import { checkEmail, checkSecondFactor, collect } from "@/lib/validate";

/** Under the sign-in form: the way back in for whoever runs the server, and for everyone else. */
function ForgotPasswordHint() {
  return (
    <div className="prose-body mt-5 flex flex-col items-center gap-2 text-center text-sm text-muted">
      <p>Forgot your password? On the server, run</p>
      <div className="flex max-w-full items-center gap-2 rounded-xl border border-line bg-surface py-1.5 pl-3 pr-1.5">
        <code className="min-w-0 truncate font-mono text-[0.8125rem] text-ink">{RESET_COMMAND}</code>
        <CopyButton value={RESET_COMMAND} label="Copy the command" />
      </div>
      <p>
        Not the server owner? Ask them for a reset link. <HowToFix href={RESET_HELP_URL} label="Read the guide" />
      </p>
    </div>
  );
}

export default function LoginPage() {
  const router = useRouter();
  const { state, refresh } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
  const [mfaMethods, setMfaMethods] = useState<MfaMethod[]>([]);
  const [passkeyOptions, setPasskeyOptions] = useState<Record<string, unknown> | null>(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<ApiError | undefined>();
  const [ssoError, setSsoError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [canUsePasskeys, setCanUsePasskeys] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<"email" | "password" | "totp", string>>>({});
  const login = useAction(api.auth.login);
  const sso = useQuery(state.status === "signed-out" ? "sso-public" : null, () => api.sso.publicInfo());

  useEffect(() => {
    if (state.status === "needs-setup") router.replace("/setup");
    if (state.status === "signed-in") {
      router.replace(safeNext(new URLSearchParams(window.location.search).get("next")));
    }
  }, [state.status, router]);

  useEffect(() => {
    // Read once in the browser: set by the API when single sign-on came back with a problem.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only values, unknown during the server render
    setSsoError(ssoErrorMessage(new URLSearchParams(window.location.search).get("sso_error")));
    setCanUsePasskeys(passkeysSupported());
  }, []);

  /** Remembers what the API offers for the second step, so the passkey button can use fresh options. */
  const askForSecondFactor = (error: ApiError) => {
    setNeedsCode(true);
    setMfaMethods(error.mfaMethods.length > 0 ? error.mfaMethods : ["totp"]);
    setPasskeyOptions(error.passkeyOptions);
  };

  const submit = async () => {
    const checked = collect({
      email: checkEmail(email, "your email address"),
      password: password ? null : "Enter your password.",
      totp: needsCode ? checkSecondFactor(code) : null,
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    setPasskeyError(undefined);
    const result = await login.run({
      email: email.trim().toLowerCase(),
      password,
      totp: needsCode ? code.trim() : undefined,
    });
    if (result.ok) {
      await refresh();
      return;
    }
    if (result.error.mfaRequired) askForSecondFactor(result.error);
    if (result.error.code === "mfa_required") {
      // Not a failure: the password was right and the account has two-step sign-in.
      login.reset();
    }
  };

  /** Passkey as the second step, after the password. */
  const secondStepWithPasskey = async () => {
    if (!passkeyOptions) return;
    setPasskeyBusy(true);
    setPasskeyError(undefined);
    login.reset();
    try {
      const passkey = await signWithPasskey(passkeyOptions);
      const result = await login.run({ email: email.trim().toLowerCase(), password, passkey });
      if (result.ok) await refresh();
      else if (result.error.mfaRequired) askForSecondFactor(result.error);
    } catch (caught) {
      setPasskeyError(toApiError(caught));
    } finally {
      setPasskeyBusy(false);
    }
  };

  /** Passkey alone, without typing anything. */
  const signInWithPasskey = async () => {
    setPasskeyBusy(true);
    setPasskeyError(undefined);
    login.reset();
    try {
      const challenge = await api.passkeys.loginOptions();
      const response = await signWithPasskey(challenge.options);
      await api.passkeys.login({ challengeId: challenge.challengeId, response });
      await refresh();
    } catch (caught) {
      setPasskeyError(toApiError(caught));
    } finally {
      setPasskeyBusy(false);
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
  const providers = sso.data?.providers ?? [];
  const requireSso = sso.data?.requireSso === true && providers.length > 0;
  const passwordVisible = !requireSso || showPassword;
  const offersPasskey = mfaMethods.includes("passkey") && passkeyOptions !== null && canUsePasskeys;
  const offersTotp = mfaMethods.includes("totp");

  return (
    <AuthFrame title="Sign in">
      <AuthCard>
        {needsCode ? (
          <>
            <IconTile icon={ShieldCheck} tone="mint" />
            <h1 className="heading mt-4 text-2xl">{offersTotp ? "Enter your code" : "Confirm it is you"}</h1>
            <p className="prose-body mt-2 text-[0.95rem] text-muted">
              {offersTotp && offersPasskey
                ? "Use your passkey, or enter the 6-digit code from your authenticator app. If you cannot use either, enter one of your recovery codes."
                : offersTotp
                  ? "Open your authenticator app and enter the 6-digit code it shows for this server. If you cannot use the app, enter one of your recovery codes instead."
                  : "Use your passkey. If you cannot, enter one of your recovery codes."}
            </p>
            {offersPasskey ? (
              <div className="mt-5">
                <Button icon={KeySquare} size="lg" className="w-full" busy={passkeyBusy} onClick={() => void secondStepWithPasskey()}>
                  Use a passkey
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <h1 className="heading text-2xl">Sign in</h1>
            <p className="prose-body mt-2 text-[0.95rem] text-muted">
              Use your administrator account for this mail server. If you were given campaign access with your mailbox, use your mailbox
              address and its password.
            </p>
            {ssoError ? (
              <Notice tone="danger" className="mt-5">
                {ssoError}
              </Notice>
            ) : null}
            {providers.length > 0 ? (
              <div className="mt-6">
                <SsoOptions providers={providers} onSignedIn={() => void refresh()} />
              </div>
            ) : null}
            {requireSso ? (
              <div className="mt-5 flex flex-col gap-3">
                <Notice tone="neutral" icon={Building2}>
                  This server asks administrators to sign in with single sign-on. Password sign-in is kept for the server owner&apos;s
                  emergency account.
                </Notice>
                {!showPassword ? (
                  <Button variant="ghost" onClick={() => setShowPassword(true)}>
                    Emergency sign-in with a password
                  </Button>
                ) : null}
              </div>
            ) : null}
          </>
        )}

        {passwordVisible || needsCode ? (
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
                label={offersTotp ? "Code" : "Recovery code"}
                value={code}
                onChange={setCode}
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                autoFocus={!offersPasskey}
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
                  autoComplete="username webauthn"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus={providers.length === 0}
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
            <FormError error={passkeyError} />
            <Button type="submit" size="lg" variant={needsCode && offersPasskey ? "outline" : "ink"} busy={login.busy && !passkeyBusy} className="w-full">
              {needsCode ? "Confirm and sign in" : "Sign in"}
            </Button>
            {needsCode ? (
              <Button
                variant="ghost"
                icon={ArrowLeft}
                onClick={() => {
                  setNeedsCode(false);
                  setCode("");
                  setMfaMethods([]);
                  setPasskeyOptions(null);
                  setPasskeyError(undefined);
                  login.reset();
                }}
              >
                Use a different account
              </Button>
            ) : canUsePasskeys && !requireSso ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-3 text-xs text-muted" aria-hidden>
                  <span className="h-px flex-1 bg-line" />
                  or
                  <span className="h-px flex-1 bg-line" />
                </div>
                <Button variant="outline" icon={KeySquare} size="lg" className="w-full" busy={passkeyBusy} onClick={() => void signInWithPasskey()}>
                  Sign in with a passkey
                </Button>
              </div>
            ) : null}
          </form>
        ) : (
          <div className="mt-4">
            <FormError error={passkeyError} />
          </div>
        )}
      </AuthCard>
      {needsCode ? (
        <p className="prose-body mt-5 text-center text-sm text-muted">
          No {offersTotp ? "app" : "passkey"} and no recovery codes left? Another administrator can reset two-step sign-in for your account
          from the Administrators page. If you run the server, <code className="font-mono text-[0.8125rem] text-ink">{RESET_COMMAND}</code>{" "}
          can turn it off too.
        </p>
      ) : passwordVisible ? (
        <ForgotPasswordHint />
      ) : null}
    </AuthFrame>
  );
}

"use client";

import { ArrowLeft, Building2, LogIn } from "lucide-react";
import { useState } from "react";
import { Button, FormError, PasswordField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import { type ApiError, toApiError } from "@/lib/api/client";
import type { SsoPublicProvider } from "@/lib/api/types";
import { useAction } from "@/lib/hooks";
import { collect, required } from "@/lib/validate";

function LdapForm({ provider, onBack, onSignedIn }: { provider: SsoPublicProvider; onBack: () => void; onSignedIn: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Partial<Record<"username" | "password", string>>>({});
  const login = useAction(api.sso.loginLdap);

  const submit = async () => {
    const checked = collect({
      username: required(username, "your user name"),
      password: password ? null : "Enter your password.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await login.run(provider.id, { username: username.trim(), password });
    if (result.ok) onSignedIn();
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4 rounded-2xl border border-line p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="text-sm font-semibold">Sign in with {provider.name}</p>
      <TextField
        label="User name"
        value={username}
        onChange={setUsername}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        autoFocus
        error={errors.username ?? login.error?.fields.username}
        hint="The name you use for your company account."
      />
      <PasswordField
        label="Password"
        value={password}
        onChange={setPassword}
        autoComplete="current-password"
        error={errors.password ?? login.error?.fields.password}
      />
      <FormError error={login.error} known={["username", "password"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" icon={LogIn} busy={login.busy}>
          Sign in
        </Button>
        <Button variant="ghost" icon={ArrowLeft} onClick={onBack} disabled={login.busy}>
          Back
        </Button>
      </div>
    </form>
  );
}

/** One button per single sign-on provider the owner has turned on. */
export function SsoOptions({ providers, onSignedIn }: { providers: SsoPublicProvider[]; onSignedIn: () => void }) {
  const [ldap, setLdap] = useState<SsoPublicProvider | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | undefined>();

  if (ldap) return <LdapForm provider={ldap} onBack={() => setLdap(null)} onSignedIn={onSignedIn} />;

  const startOidc = async (provider: SsoPublicProvider) => {
    setStarting(provider.id);
    setError(undefined);
    try {
      const { url } = await api.sso.startOidc(provider.id);
      // Off to the identity provider; it sends the browser back to the API, which returns here signed in.
      window.location.assign(url);
    } catch (caught) {
      setError(toApiError(caught));
      setStarting(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {providers.map((provider) => (
        <Button
          key={provider.id}
          variant="outline"
          size="lg"
          icon={Building2}
          className="w-full"
          busy={starting === provider.id}
          disabled={starting !== null && starting !== provider.id}
          onClick={() => (provider.kind === "ldap" ? setLdap(provider) : void startOidc(provider))}
        >
          <span className="truncate">Sign in with {provider.name}</span>
        </Button>
      ))}
      <FormError error={error} />
    </div>
  );
}

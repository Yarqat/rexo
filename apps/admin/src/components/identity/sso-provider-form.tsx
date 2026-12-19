"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useScope } from "@/components/shell";
import { Button, CopyValue, FormError, IconButton, PasswordField, SelectField, Switch, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { SsoGroupMapping, SsoKind, SsoProvider, SsoProviderCreateInput, SsoProviderUpdateInput } from "@/lib/api/types";
import { useAction } from "@/lib/hooks";
import { collect, required } from "@/lib/validate";

/** The address the identity provider must send people back to. */
export function oidcRedirectUri(provider: SsoProvider | null): string {
  if (provider?.oidc?.redirectUri) return provider.oidc.redirectUri;
  if (typeof window === "undefined") return "/api/v1/auth/sso/oidc/callback";
  return `${window.location.origin}/api/v1/auth/sso/oidc/callback`;
}

function secretHint(set: boolean | undefined, last4: string | null | undefined, what: string): string {
  if (set) return `A ${what} is saved${last4 ? ` (ending ${last4})` : ""}. Leave this empty to keep it.`;
  return `Stored encrypted. It is never shown again after saving.`;
}

const KNOWN_FIELDS = [
  "issuer",
  "clientId",
  "clientSecret",
  "scopes",
  "emailClaim",
  "url",
  "bindDn",
  "bindPassword",
  "baseDn",
  "userFilter",
  "emailAttribute",
  "groupAttribute",
  "groupMappings",
];

type Field =
  | "name"
  | "issuer"
  | "clientId"
  | "clientSecret"
  | "url"
  | "bindDn"
  | "bindPassword"
  | "baseDn"
  | "autoProvision";

/**
 * Create or change one provider. Secrets are write-only: the form never
 * receives them, and leaving the field empty keeps the stored one.
 */
export function SsoProviderForm({
  kind,
  provider,
  onSaved,
  onCancel,
}: {
  kind: SsoKind;
  provider: SsoProvider | null;
  onSaved: (provider: SsoProvider) => void;
  onCancel: () => void;
}) {
  const { organizations } = useScope();
  const oidc = provider?.oidc;
  const ldap = provider?.ldap;
  const [name, setName] = useState(provider?.name ?? (kind === "oidc" ? "Company account" : "Company directory"));
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  // OpenID Connect
  const [issuer, setIssuer] = useState(oidc?.issuer ?? "");
  const [clientId, setClientId] = useState(oidc?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [scopes, setScopes] = useState(oidc?.scopes ?? "openid email profile");
  const [emailClaim, setEmailClaim] = useState(oidc?.emailClaim ?? "email");
  const [requireVerifiedEmail, setRequireVerifiedEmail] = useState(oidc?.requireVerifiedEmail ?? true);
  // LDAP
  const [url, setUrl] = useState(ldap?.url ?? "");
  const [startTls, setStartTls] = useState(ldap?.startTls ?? false);
  const [bindDn, setBindDn] = useState(ldap?.bindDn ?? "");
  const [bindPassword, setBindPassword] = useState("");
  const [baseDn, setBaseDn] = useState(ldap?.baseDn ?? "");
  const [userFilter, setUserFilter] = useState(ldap?.userFilter ?? "");
  const [emailAttribute, setEmailAttribute] = useState(ldap?.emailAttribute ?? "mail");
  const [groupAttribute, setGroupAttribute] = useState(ldap?.groupAttribute ?? "memberOf");
  const [mappings, setMappings] = useState<SsoGroupMapping[]>(ldap?.groupMappings ?? []);
  // Auto-provisioning
  const [provision, setProvision] = useState(provider?.autoProvision.enabled ?? false);
  const [provisionOrg, setProvisionOrg] = useState(provider?.autoProvision.organizationId ?? "");
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});

  const save = useAction(async () => {
    const autoProvision = { enabled: provision, organizationId: provisionOrg || null };
    const groupMappings = mappings.filter((m) => m.group.trim() && m.organizationId).map((m) => ({ ...m, group: m.group.trim() }));
    if (provider) {
      const input: SsoProviderUpdateInput = { name: name.trim(), enabled, autoProvision };
      if (kind === "oidc") {
        input.oidc = { issuer: issuer.trim(), clientId: clientId.trim(), scopes: scopes.trim(), emailClaim: emailClaim.trim(), requireVerifiedEmail };
        if (clientSecret) input.oidc.clientSecret = clientSecret;
      } else {
        input.ldap = {
          url: url.trim(),
          startTls,
          bindDn: bindDn.trim(),
          baseDn: baseDn.trim(),
          userFilter: userFilter.trim(),
          emailAttribute: emailAttribute.trim(),
          groupAttribute: groupAttribute.trim(),
          groupMappings,
        };
        if (bindPassword) input.ldap.bindPassword = bindPassword;
      }
      return api.sso.updateProvider(provider.id, input);
    }
    const input: SsoProviderCreateInput = { kind, name: name.trim(), enabled, autoProvision };
    if (kind === "oidc") {
      input.oidc = {
        issuer: issuer.trim(),
        clientId: clientId.trim(),
        clientSecret: clientSecret || undefined,
        scopes: scopes.trim() || undefined,
        emailClaim: emailClaim.trim() || undefined,
        requireVerifiedEmail,
      };
    } else {
      input.ldap = {
        url: url.trim(),
        startTls,
        bindDn: bindDn.trim(),
        bindPassword: bindPassword || undefined,
        baseDn: baseDn.trim(),
        userFilter: userFilter.trim() || undefined,
        emailAttribute: emailAttribute.trim() || undefined,
        groupAttribute: groupAttribute.trim() || undefined,
        groupMappings,
      };
    }
    return api.sso.createProvider(input);
  });

  const submit = async () => {
    const checked = collect<Field>({
      name: required(name, "a name people see on the sign-in page"),
      issuer: kind === "oidc" ? (/^https:\/\/\S+$/.test(issuer.trim()) ? null : "Enter the provider's address, starting with https://.") : null,
      clientId: kind === "oidc" ? required(clientId, "the client ID from your identity provider") : null,
      clientSecret: kind === "oidc" && !provider && !clientSecret ? "Enter the client secret from your identity provider." : null,
      url:
        kind === "ldap"
          ? /^ldaps?:\/\/\S+$/i.test(url.trim())
            ? !startTls && /^ldap:/i.test(url.trim())
              ? "Use an ldaps:// address, or turn on STARTTLS: passwords must not travel unencrypted."
              : null
            : "Enter the directory's address, such as ldaps://ldap.example.org."
          : null,
      bindDn: kind === "ldap" ? required(bindDn, "the account Rexo uses to search the directory") : null,
      bindPassword: kind === "ldap" && !provider && !bindPassword ? "Enter the password of that account." : null,
      baseDn: kind === "ldap" ? required(baseDn, "where in the directory to look for people") : null,
      autoProvision: provision && !provisionOrg ? "Choose the organisation new administrators join." : null,
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await save.run();
    if (result.ok) onSaved(result.value);
  };

  const fieldError = (field: string) => errors[field as Field] ?? save.error?.fields[field] ?? save.error?.fields[`${kind}.${field}`];
  const orgOptions = organizations.map((o) => ({ value: o.id, label: o.name }));

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField
        label="Name on the sign-in page"
        value={name}
        onChange={setName}
        maxLength={60}
        autoComplete="off"
        error={fieldError("name")}
        hint={`People see “Sign in with ${name.trim() || "…"}”.`}
      />

      {kind === "oidc" ? (
        <>
          <CopyValue label="Redirect address to register with your provider" value={oidcRedirectUri(provider)} />
          <TextField
            label="Provider address (issuer)"
            type="url"
            value={issuer}
            onChange={setIssuer}
            placeholder="https://login.example.org"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            error={fieldError("issuer")}
            hint="Rexo reads the provider's settings from this address followed by /.well-known/openid-configuration."
          />
          <TextField label="Client ID" value={clientId} onChange={setClientId} autoComplete="off" spellCheck={false} mono error={fieldError("clientId")} />
          <PasswordField
            label="Client secret"
            value={clientSecret}
            onChange={setClientSecret}
            autoComplete="new-password"
            error={fieldError("clientSecret")}
            hint={secretHint(oidc?.clientSecretSet, oidc?.clientSecretLast4, "client secret")}
          />
          <TextField label="Scopes" value={scopes} onChange={setScopes} autoComplete="off" spellCheck={false} mono error={fieldError("scopes")} hint="Separated by spaces. Must include openid and email." />
          <TextField
            label="Claim that holds the email address"
            value={emailClaim}
            onChange={setEmailClaim}
            autoComplete="off"
            spellCheck={false}
            mono
            error={fieldError("emailClaim")}
            hint="People are matched to administrators on this server by this email address."
          />
          <Switch
            label="Only accept confirmed email addresses"
            description="Refuse sign-in when the provider says it has not confirmed the email address. Leave on unless your provider never says."
            checked={requireVerifiedEmail}
            onChange={setRequireVerifiedEmail}
          />
        </>
      ) : (
        <>
          <TextField
            label="Directory address"
            value={url}
            onChange={setUrl}
            placeholder="ldaps://ldap.example.org"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            error={fieldError("url")}
          />
          <Switch
            label="Use STARTTLS"
            description="For an ldap:// address on a server that switches to encryption after connecting. An ldaps:// address is encrypted from the start."
            checked={startTls}
            onChange={setStartTls}
          />
          <TextField
            label="Search account"
            value={bindDn}
            onChange={setBindDn}
            placeholder="cn=rexo,ou=services,dc=example,dc=org"
            autoComplete="off"
            spellCheck={false}
            mono
            error={fieldError("bindDn")}
            hint="A read-only account Rexo signs in with to find people."
          />
          <PasswordField
            label="Search account password"
            value={bindPassword}
            onChange={setBindPassword}
            autoComplete="new-password"
            error={fieldError("bindPassword")}
            hint={secretHint(ldap?.bindPasswordSet, ldap?.bindPasswordLast4, "password")}
          />
          <TextField
            label="Where to look for people"
            value={baseDn}
            onChange={setBaseDn}
            placeholder="ou=people,dc=example,dc=org"
            autoComplete="off"
            spellCheck={false}
            mono
            error={fieldError("baseDn")}
          />
          <TextField
            label="Search filter"
            value={userFilter}
            onChange={setUserFilter}
            optional
            placeholder="(uid={username})"
            autoComplete="off"
            spellCheck={false}
            mono
            error={fieldError("userFilter")}
            hint="{username} is replaced by what the person types. Leave empty for the usual filter."
          />
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Email attribute" value={emailAttribute} onChange={setEmailAttribute} autoComplete="off" spellCheck={false} mono error={fieldError("emailAttribute")} />
            <TextField label="Group attribute" value={groupAttribute} onChange={setGroupAttribute} autoComplete="off" spellCheck={false} mono error={fieldError("groupAttribute")} />
          </div>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm font-semibold">Groups that may sign in</legend>
            <p className="prose-body text-sm text-muted">
              When you list groups here, only their members can sign in, and new administrators made from them manage the organisation
              you choose. Leave empty to let anyone with a matching administrator account sign in.
            </p>
            {mappings.map((mapping, index) => (
              <div key={index} className="flex flex-wrap items-end gap-3 rounded-xl border border-line p-3">
                <div className="min-w-0 flex-1 basis-56">
                  <TextField
                    label="Group"
                    value={mapping.group}
                    onChange={(value) => setMappings(mappings.map((m, i) => (i === index ? { ...m, group: value } : m)))}
                    placeholder="cn=mail-admins,ou=groups,dc=example,dc=org"
                    autoComplete="off"
                    spellCheck={false}
                    mono
                  />
                </div>
                <div className="min-w-0 flex-1 basis-40">
                  <SelectField
                    label="Organisation"
                    value={mapping.organizationId}
                    onChange={(value) => setMappings(mappings.map((m, i) => (i === index ? { ...m, organizationId: value } : m)))}
                    options={orgOptions}
                    placeholder="Choose"
                  />
                </div>
                <IconButton icon={Trash2} tone="danger" label="Remove this group" className="mb-1" onClick={() => setMappings(mappings.filter((_, i) => i !== index))} />
              </div>
            ))}
            <div>
              <Button
                variant="outline"
                size="sm"
                icon={Plus}
                onClick={() => setMappings([...mappings, { group: "", organizationId: orgOptions[0]?.value ?? "" }])}
              >
                Add a group
              </Button>
            </div>
            {fieldError("groupMappings") ? <p className="text-sm text-danger">{fieldError("groupMappings")}</p> : null}
          </fieldset>
        </>
      )}

      <div className="flex flex-col gap-4 rounded-xl border border-line p-4">
        <Switch
          label="Create administrators on first sign-in"
          description="Someone without an administrator account here gets one the first time they sign in, as an administrator of the organisation below. Leave off to allow only people who already have an account."
          checked={provision}
          onChange={setProvision}
        />
        {provision ? (
          <SelectField
            label="Organisation new administrators manage"
            value={provisionOrg}
            onChange={setProvisionOrg}
            options={orgOptions}
            placeholder="Choose an organisation"
            error={errors.autoProvision ?? save.error?.fields["autoProvision.organizationId"]}
          />
        ) : null}
      </div>

      <Switch label="Show on the sign-in page" description="Turn off to stop sign-in through this provider without deleting its settings." checked={enabled} onChange={setEnabled} />

      <FormError error={save.error} known={["name", ...KNOWN_FIELDS, ...KNOWN_FIELDS.map((field) => `${kind}.${field}`)]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={save.busy}>
          {provider ? "Save changes" : "Add provider"}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={save.busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

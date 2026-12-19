"use client";

import Link from "next/link";
import {
  Ban,
  CircleCheck,
  Info,
  KeyRound,
  Link2,
  LogOut,
  Mail,
  Megaphone,
  Plus,
  Settings2,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Users,
} from "lucide-react";
import { useId, useState } from "react";
import { useAuth, useMe } from "@/components/auth";
import { ConfirmDialog, Dialog } from "@/components/dialog";
import { useScope } from "@/components/shell";
import { DeniedState, EmptyState, ErrorState, LoadingState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { useToast } from "@/components/toast";
import {
  Badge,
  Button,
  Card,
  CopyValue,
  FormError,
  IconButton,
  Notice,
  PageHeader,
  PasswordField,
  SelectField,
  Switch,
  TextField,
} from "@/components/ui";
import { api } from "@/lib/api";
import type { Admin, ApiToken, Organization, Role, RoleGrant, RoleInput } from "@/lib/api/types";
import { formatDate, formatDateTime, relativeTime } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { resetLinkFor } from "@/lib/password-reset";
import { ROLE_HELP, ROLE_LABEL, can, describeRoles, isCampaignOnly, isOwner } from "@/lib/permissions";
import { checkEmail, checkPassword, collect, required } from "@/lib/validate";

/**
 * The form offers one kind of role at a time: owner, administrator of one
 * organisation, or administrator of chosen domains in one organisation. The
 * API stores one grant per organisation or domain; these two functions
 * translate between the two.
 */
interface RoleChoice {
  role: Role;
  organizationId: string;
  domainIds: string[];
}

function choiceFromGrants(grants: RoleGrant[], fallbackOrganizationId: string): RoleChoice {
  if (grants.some((g) => g.role === "owner")) return { role: "owner", organizationId: fallbackOrganizationId, domainIds: [] };
  const org = grants.find((g) => g.role === "org_admin");
  if (org) return { role: "org_admin", organizationId: org.organizationId ?? fallbackOrganizationId, domainIds: [] };
  const domains = grants.filter((g) => g.role === "domain_admin");
  if (domains.length > 0) {
    return {
      role: "domain_admin",
      organizationId: domains[0].organizationId ?? fallbackOrganizationId,
      domainIds: domains.map((g) => g.domainId).filter((id): id is string => Boolean(id)),
    };
  }
  return { role: "org_admin", organizationId: fallbackOrganizationId, domainIds: [] };
}

function grantsFromChoice(choice: RoleChoice): RoleInput[] {
  if (choice.role === "owner") return [{ role: "owner" }];
  if (choice.role === "org_admin") return [{ role: "org_admin", organizationId: choice.organizationId }];
  return choice.domainIds.map((domainId) => ({ role: "domain_admin", domainId }));
}

/** True when the stored grants are exactly what the form can express, so saving them back changes nothing. */
function isSimple(grants: RoleGrant[]): boolean {
  if (grants.length === 0) return true;
  const kinds = new Set(grants.map((g) => g.role));
  if (kinds.size > 1) return false;
  if (kinds.has("owner")) return true;
  if (kinds.has("org_admin")) return grants.length === 1;
  return new Set(grants.map((g) => g.organizationId)).size === 1;
}

function sameChoice(a: RoleChoice, b: RoleChoice): boolean {
  if (a.role !== b.role) return false;
  if (a.role === "owner") return true;
  if (a.organizationId !== b.organizationId) return false;
  return a.role === "org_admin" || [...a.domainIds].sort().join() === [...b.domainIds].sort().join();
}

function DomainChecklist({
  organizationId,
  selected,
  onChange,
  error,
}: {
  organizationId: string;
  selected: string[];
  onChange: (ids: string[]) => void;
  error?: string;
}) {
  const groupId = useId();
  const domains = useQuery(organizationId ? `admin-domains:${organizationId}` : null, () =>
    api.domains.list({ organizationId, pageSize: 100 }),
  );
  return (
    <fieldset aria-describedby={error ? `${groupId}-error` : undefined}>
      <legend className="mb-1.5 text-sm font-semibold">Domains they manage</legend>
      {!organizationId ? (
        <p className="text-sm text-muted">Choose an organisation first.</p>
      ) : domains.error ? (
        <FormError error={domains.error} />
      ) : !domains.data ? (
        <LoadingState label="Loading domains" compact />
      ) : domains.data.items.length === 0 ? (
        <p className="text-sm text-muted">This organisation has no domains yet. Add a domain first.</p>
      ) : (
        <ul className="max-h-48 overflow-y-auto rounded-xl border border-line-strong">
          {domains.data.items.map((domain) => {
            const checked = selected.includes(domain.id);
            return (
              <li key={domain.id} className="border-b border-line last:border-b-0">
                <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-[0.95rem] hover:bg-blush/60">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onChange(checked ? selected.filter((id) => id !== domain.id) : [...selected, domain.id])}
                    className="size-4 accent-[var(--brand)]"
                  />
                  <span className="min-w-0 truncate">{domain.displayName}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {domains.data && domains.data.total > domains.data.items.length ? (
        <p className="mt-1.5 text-sm text-muted">Only the first {domains.data.items.length} domains of this organisation are listed.</p>
      ) : null}
      {error ? (
        <p id={`${groupId}-error`} className="mt-1.5 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function RoleFields({
  choice,
  onChange,
  organizations,
  allowOwner,
  errors,
}: {
  choice: RoleChoice;
  onChange: (choice: RoleChoice) => void;
  organizations: Organization[];
  allowOwner: boolean;
  errors: { organizationId?: string; domainIds?: string };
}) {
  const options: Role[] = allowOwner ? ["owner", "org_admin", "domain_admin"] : ["org_admin", "domain_admin"];
  return (
    <>
      <SelectField
        label="Role"
        value={choice.role}
        onChange={(value) => onChange({ ...choice, role: value as Role })}
        options={options.map((option) => ({ value: option, label: ROLE_LABEL[option] }))}
        hint={ROLE_HELP[choice.role]}
      />
      {choice.role !== "owner" ? (
        <SelectField
          label="Organisation"
          value={choice.organizationId}
          onChange={(value) => onChange({ ...choice, organizationId: value, domainIds: [] })}
          placeholder="Choose an organisation"
          options={organizations.map((org) => ({ value: org.id, label: org.name }))}
          error={errors.organizationId}
        />
      ) : null}
      {choice.role === "domain_admin" ? (
        <DomainChecklist
          organizationId={choice.organizationId}
          selected={choice.domainIds}
          onChange={(domainIds) => onChange({ ...choice, domainIds })}
          error={errors.domainIds}
        />
      ) : null}
    </>
  );
}

function checkChoice(choice: RoleChoice) {
  return {
    organizationId: choice.role === "owner" || choice.organizationId ? null : "Choose an organisation.",
    domainIds: choice.role !== "domain_admin" || choice.domainIds.length > 0 ? null : "Choose at least one domain.",
  };
}

type CreateField = "name" | "email" | "password" | "organizationId" | "domainIds";

function CreateAdminForm({
  organizations,
  allowOwner,
  onCreated,
  onCancel,
}: {
  organizations: Organization[];
  allowOwner: boolean;
  onCreated: (admin: Admin) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [choice, setChoice] = useState<RoleChoice>({
    role: "org_admin",
    organizationId: organizations.length === 1 ? organizations[0].id : "",
    domainIds: [],
  });
  const [errors, setErrors] = useState<Partial<Record<CreateField, string>>>({});
  const create = useAction(api.admins.create);

  const submit = async () => {
    const checked = collect<CreateField>({
      name: required(name, "their name"),
      email: checkEmail(email, "their email address"),
      password: checkPassword(password),
      ...checkChoice(choice),
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await create.run({
      name: name.trim(),
      email: email.trim().toLowerCase(),
      password,
      roles: grantsFromChoice(choice),
    });
    if (result.ok) onCreated(result.value);
  };

  const fieldError = (field: "name" | "email" | "password") => errors[field] ?? create.error?.fields[field];

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField label="Name" value={name} onChange={setName} autoComplete="off" error={fieldError("name")} />
      <TextField
        label="Email address"
        type="email"
        value={email}
        onChange={setEmail}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={fieldError("email")}
        hint="They sign in to this panel with it. It cannot be changed later."
      />
      <PasswordField
        label="Password"
        value={password}
        onChange={setPassword}
        canGenerate
        error={fieldError("password")}
        hint="At least 10 characters. Pass it on safely; it is not shown again after you save."
      />
      <RoleFields choice={choice} onChange={setChoice} organizations={organizations} allowOwner={allowOwner} errors={errors} />
      {/* The API reports role problems under "roles", which has no single field here, so it is listed with the message. */}
      <FormError error={create.error} known={["name", "email", "password"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={create.busy}>
          Add administrator
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={create.busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-line pt-5 first:border-t-0 first:pt-0">
      <h3 className="label mb-3.5 text-[0.6875rem] text-muted">{title}</h3>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

/** "On with an authenticator app and 2 passkeys." and the like. */
function secondFactorSummary(admin: Admin): string {
  const passkeys = admin.passkeys === 1 ? "1 passkey" : `${admin.passkeys} passkeys`;
  if (admin.mfaEnabled && admin.passkeys > 0) return `On, with an authenticator app and ${passkeys}.`;
  if (admin.mfaEnabled) return "On, with an authenticator app.";
  return `On, with ${passkeys}.`;
}

function tokenExpired(token: ApiToken): boolean {
  return token.expiresAt !== null && new Date(token.expiresAt).getTime() < Date.now();
}

/**
 * Another administrator's API tokens, with a way to revoke each one. Owners
 * see everyone's; an organisation's administrator sees the tokens of the
 * administrators they manage. `version` changes whenever something the
 * caller did may have deleted the tokens, so the list is loaded again.
 */
function AdminTokens({ admin, version }: { admin: Admin; version: number }) {
  const toast = useToast();
  const label = admin.name || admin.email;
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const tokens = useQuery(`admin-tokens:${admin.id}:${version}`, () => api.admins.tokens(admin.id, { pageSize: 100 }));

  return (
    <>
      {tokens.error ? (
        <ErrorState error={tokens.error} onRetry={tokens.reload} compact />
      ) : !tokens.data ? (
        <LoadingState label="Loading API tokens" compact />
      ) : tokens.data.items.length === 0 ? (
        <p className="text-sm text-muted">{label} has no API tokens.</p>
      ) : (
        <ul className="rounded-xl border border-line-strong">
          {tokens.data.items.map((token) => (
            <li key={token.id} className="flex items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0">
              <KeyRound className="size-4 shrink-0 text-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-[0.95rem] font-semibold">
                  <span className="min-w-0 truncate">{token.name}</span>
                  {tokenExpired(token) ? <Badge tone="danger">Expired</Badge> : null}
                </p>
                <p className="text-[0.8125rem] text-muted">
                  <span className="font-mono">{token.prefix}…</span> · created {formatDate(token.createdAt)} ·{" "}
                  {token.lastUsedAt ? `last used ${relativeTime(token.lastUsedAt)}` : "never used"} ·{" "}
                  {token.expiresAt ? `${tokenExpired(token) ? "expired" : "expires"} ${formatDate(token.expiresAt)}` : "no expiry"}
                </p>
              </div>
              <IconButton icon={Trash2} tone="danger" label={`Revoke token ${token.name}`} onClick={() => setRevoking(token)} />
            </li>
          ))}
        </ul>
      )}
      {tokens.data && tokens.data.total > tokens.data.items.length ? (
        <p className="text-sm text-muted">Only the newest {tokens.data.items.length} tokens are listed.</p>
      ) : null}

      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title="Revoke this token?"
        confirmLabel="Revoke token"
        onConfirm={async () => {
          if (!revoking) return;
          await api.admins.removeToken(admin.id, revoking.id);
          toast(`Token “${revoking.name}” of ${label} was revoked.`);
          tokens.reload();
        }}
      >
        Any program using <strong>{revoking?.name || "this token"}</strong> on behalf of {label} will be refused from now on. This cannot be
        undone; they can create a new token themselves.
      </ConfirmDialog>
    </>
  );
}

/**
 * Changing someone else's sign-in address is for server owners only, and is
 * treated like a password reset: the account is signed out everywhere and
 * its API tokens are deleted.
 */
function EmailSection({ admin, onChanged }: { admin: Admin; onChanged: (admin: Admin) => void }) {
  const toast = useToast();
  const [email, setEmail] = useState(admin.email);
  const [error, setError] = useState<string | undefined>();
  const save = useAction(api.admins.update);
  const unchanged = email.trim().toLowerCase() === admin.email;

  const submit = async () => {
    const problem = checkEmail(email.trim(), "their new email address");
    setError(problem ?? undefined);
    if (problem) return;
    const result = await save.run(admin.id, { email: email.trim() });
    if (result.ok) {
      onChanged(result.value);
      toast(`${admin.name || result.value.email} now signs in with ${result.value.email}.`);
    }
  };

  return (
    <Section title="Email address">
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <TextField
          label="Sign-in email address"
          type="email"
          value={email}
          onChange={setEmail}
          autoComplete="off"
          error={error ?? save.error?.fields.email}
          hint="Changing it signs them out everywhere and deletes their API tokens. They sign in again with the new address and their current password."
        />
        <FormError error={save.error} known={["email"]} />
        <div>
          <Button type="submit" variant="outline" busy={save.busy} disabled={unchanged}>
            Change email address
          </Button>
        </div>
      </form>
    </Section>
  );
}

/** Everything that can be done to one administrator. Your own account only offers your name here. */
function AdminManager({
  admin,
  isSelf,
  organizations,
  allowOwner,
  onChanged,
}: {
  admin: Admin;
  isSelf: boolean;
  organizations: Organization[];
  allowOwner: boolean;
  onChanged: (admin: Admin) => void;
}) {
  const toast = useToast();
  const label = admin.name || admin.email;
  // Campaign access is given and removed under Campaigns, People; saving roles here keeps it.
  const adminRoles = admin.roles.filter((grant) => grant.role !== "campaign_manager");
  const hasCampaignAccess = adminRoles.length < admin.roles.length;
  const campaignOnly = isCampaignOnly(admin.roles);
  const initialChoice = choiceFromGrants(adminRoles, organizations.length === 1 ? organizations[0].id : "");

  const [name, setName] = useState(admin.name);
  const [choice, setChoice] = useState<RoleChoice>(initialChoice);
  const [errors, setErrors] = useState<Partial<Record<"name" | "organizationId" | "domainIds", string>>>({});
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmLink, setConfirmLink] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [resetLink, setResetLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const hasSecondFactor = admin.mfaEnabled || admin.passkeys > 0;
  // Bumped after any change that deletes their API tokens, so the list below is fetched again.
  const [tokensVersion, setTokensVersion] = useState(0);
  const tokensChanged = () => setTokensVersion((v) => v + 1);

  const save = useAction(api.admins.update);
  const toggle = useAction(api.admins.update);

  const simple = isSimple(adminRoles);
  const rolesChanged = !campaignOnly && (!simple || !sameChoice(choice, initialChoice));

  const saveDetails = async () => {
    const checked = collect({
      name: required(name, "their name"),
      ...(isSelf || campaignOnly ? { organizationId: null, domainIds: null } : checkChoice(choice)),
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await save.run(admin.id, {
      name: name.trim(),
      // Roles are only sent when they really change: changing them signs the person out everywhere.
      ...(!isSelf && rolesChanged ? { roles: grantsFromChoice(choice) } : {}),
    });
    if (result.ok) {
      onChanged(result.value);
      if (!isSelf && rolesChanged) tokensChanged();
      toast(`Changes to ${label} saved.`);
    }
  };

  const setDisabled = async (disabled: boolean) => {
    const result = await toggle.run(admin.id, { disabled });
    if (result.ok) {
      onChanged(result.value);
      tokensChanged();
      toast(disabled ? `${label} can no longer sign in.` : `${label} can sign in again.`);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <Section title={isSelf ? "Your details" : "Details and role"}>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveDetails();
          }}
        >
          <TextField label="Name" value={name} onChange={setName} autoComplete="off" error={errors.name ?? save.error?.fields.name} />
          {isSelf ? (
            <Notice tone="neutral" icon={Info}>
              You cannot change your own role, turn off your own account or delete it. Another administrator has to do that. Your
              email address, password and two-step sign-in are on the{" "}
              <Link href="/account" className="font-semibold text-brand-text hover:underline">
                Account security
              </Link>{" "}
              page.
            </Notice>
          ) : campaignOnly ? (
            <Notice tone="neutral" icon={Megaphone} title="Campaigns only">
              {label} can use campaigns and nothing else. Give or remove that access under{" "}
              <Link href="/campaigns/people" className="font-semibold text-brand-text hover:underline">
                Campaigns, People
              </Link>
              .
            </Notice>
          ) : (
            <>
              {!simple ? (
                <Notice tone="warn" icon={Info} title="This administrator has a mix of roles">
                  {describeRoles(adminRoles, (id) => organizations.find((org) => org.id === id)?.name)}. Saving replaces all of them
                  with the single role chosen below.
                </Notice>
              ) : null}
              <RoleFields choice={choice} onChange={setChoice} organizations={organizations} allowOwner={allowOwner} errors={errors} />
              {hasCampaignAccess ? (
                <p className="prose-body text-sm text-muted">
                  {label} also has campaign access. It stays when you save; change it under Campaigns, People.
                </p>
              ) : null}
              {rolesChanged ? (
                <p className="prose-body text-sm text-muted">
                  Changing the role signs {label} out everywhere and deletes their API tokens; they sign in again with the new access.
                </p>
              ) : null}
            </>
          )}
          <FormError error={save.error} known={["name"]} />
          <div>
            <Button type="submit" variant="outline" busy={save.busy}>
              Save changes
            </Button>
          </div>
        </form>
      </Section>

      {isSelf ? null : (
        <>
          {allowOwner && !admin.mailboxSignIn ? (
            <EmailSection
              key={admin.email}
              admin={admin}
              onChanged={(updated) => {
                onChanged(updated);
                tokensChanged();
              }}
            />
          ) : null}

          <Section title="Sign-in">
            <Switch
              label="Can sign in"
              description="Turn off to lock this person out without deleting their account. They are signed out at once and their API tokens are deleted."
              checked={!admin.disabled}
              busy={toggle.busy}
              onChange={(value) => void setDisabled(!value)}
            />
            <FormError error={toggle.error} />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="prose-body min-w-0 flex-1 basis-56 text-sm text-muted">
                Ends every session of {label} at once, on every device. They can sign in again straight away; their API tokens keep working.
              </p>
              <Button variant="outline" icon={LogOut} onClick={() => setConfirmSignOut(true)}>
                Sign out everywhere
              </Button>
            </div>
          </Section>

          <Section title="Two-step sign-in">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="prose-body min-w-0 flex-1 basis-56 text-sm text-muted">
                {hasSecondFactor
                  ? `${secondFactorSummary(admin)} If they lost their phone or security key and their recovery codes, turn it off so they can sign in with their password and set it up again.`
                  : "Off. Only they can turn it on, from their own Account security page."}
              </p>
              {hasSecondFactor ? (
                <Button variant="danger-outline" icon={ShieldOff} onClick={() => setConfirmReset(true)}>
                  Turn off two-step sign-in
                </Button>
              ) : null}
            </div>
          </Section>

          <Section title="Password">
            {admin.mailboxSignIn ? (
              <Notice tone="neutral" icon={Mail} title="Signs in with their mailbox">
                {label} uses the address and password of their mailbox, so neither can be changed here. They change the password in
                webmail. If they have forgotten it, set a new password for the mailbox on the Mailboxes page.
              </Notice>
            ) : admin.disabled ? (
              <p className="prose-body text-sm text-muted">
                This account is turned off. Turn sign-in back on above before you make a password reset link.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="prose-body min-w-0 flex-1 basis-56 text-sm text-muted">
                    For someone who forgot theirs: a one-time link with which they choose a new password themselves. It works once, for 24
                    hours. Their current password keeps working until they use it.
                  </p>
                  <Button variant="outline" icon={Link2} onClick={() => setConfirmLink(true)}>
                    {resetLink ? "Make a new link" : "Make a reset link"}
                  </Button>
                </div>
                {resetLink ? (
                  <Notice tone="pass" icon={CircleCheck} title="Reset link ready">
                    Give it to {label} in person or over a channel you trust. It is shown only now, works once and stops working on{" "}
                    {formatDateTime(resetLink.expiresAt)}.
                    <div className="mt-3">
                      <CopyValue label="Reset link" value={resetLink.url} />
                    </div>
                  </Notice>
                ) : null}
              </>
            )}
          </Section>

          <Section title="API tokens">
            <p className="prose-body text-sm text-muted">
              Tokens {label} made for their own programs. Each acts with their role. Revoke one you do not recognise or that is no longer
              needed.
            </p>
            <AdminTokens admin={admin} version={tokensVersion} />
          </Section>
        </>
      )}

      <ConfirmDialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Turn off two-step sign-in?"
        confirmLabel="Turn off two-step sign-in"
        typeToConfirm={admin.email}
        onConfirm={async () => {
          onChanged(await api.admins.update(admin.id, { resetMfa: true }));
          tokensChanged();
          toast(`Two-step sign-in and passkeys were removed from ${label}.`);
        }}
      >
        <strong>{label}</strong> ({admin.email}) will be able to sign in with their password alone until they set two-step sign-in up
        again. Their authenticator code and recovery codes stop working, their passkeys are removed, they are signed out everywhere and
        their API tokens are deleted. Only do this if you are sure the request really comes from them. Type their email address to
        confirm.
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmLink}
        onClose={() => setConfirmLink(false)}
        title="Make a password reset link?"
        confirmLabel="Make the link"
        danger={false}
        onConfirm={async () => {
          const link = await api.admins.passwordResetLink(admin.id);
          // Built from the address this panel is open at, which is the one they can reach.
          setResetLink({ url: resetLinkFor(window.location.origin, link.token), expiresAt: link.expiresAt });
          toast(`Reset link made for ${label}.`);
        }}
      >
        Anyone who has the link can choose a new password for <strong>{admin.email}</strong> within the next 24 hours. Only make it if you
        are sure the request really comes from them. Any earlier link for this account stops working.
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmSignOut}
        onClose={() => setConfirmSignOut(false)}
        title="Sign out everywhere?"
        confirmLabel="Sign out everywhere"
        onConfirm={async () => {
          const result = await api.admins.signOut(admin.id);
          toast(
            result.signedOut === 0
              ? `${label} was not signed in anywhere.`
              : `${label} was signed out of ${result.signedOut} ${result.signedOut === 1 ? "session" : "sessions"}.`,
          );
        }}
      >
        Every session of <strong>{admin.email}</strong> ends now, in every browser. They can sign in again with their password.
      </ConfirmDialog>
    </div>
  );
}

export default function AdminsPage() {
  const me = useMe();
  const { refresh } = useAuth();
  const toast = useToast();
  const { organizations, orgName } = useScope();
  const allowed = can(me.roles, "admins");
  const controls = useListControls();
  const [creating, setCreating] = useState(false);
  const [managingId, setManagingId] = useState<string | null>(null);
  const [managed, setManaged] = useState<Admin | null>(null);
  const [deleting, setDeleting] = useState<Admin | null>(null);

  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined };
  const list = useQuery(allowed ? `admins:${JSON.stringify(params)}` : null, () => api.admins.list(params));
  const current = managed && managed.id === managingId ? managed : (list.data?.items.find((a) => a.id === managingId) ?? null);
  const open = (admin: Admin) => {
    setManaged(null);
    setManagingId(admin.id);
  };

  const columns: Column<Admin>[] = [
    {
      id: "name",
      header: "Administrator",
      cell: (admin) => (
        <div className="min-w-0">
          <p className="flex max-w-[60vw] flex-wrap items-center gap-2 font-semibold sm:max-w-xs">
            <button type="button" onClick={() => open(admin)} className="truncate rounded text-left hover:text-brand-text">
              {admin.name || admin.email}
            </button>
            {admin.id === me.admin.id ? <Badge tone="brand">You</Badge> : null}
            {admin.disabled ? (
              <Badge tone="danger" icon={Ban}>
                Turned off
              </Badge>
            ) : null}
          </p>
          <p className="max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{admin.email}</p>
          <p className="mt-1 text-[0.8125rem] text-muted md:hidden">{describeRoles(admin.roles, orgName)}</p>
        </div>
      ),
    },
    { id: "role", header: "Role", hideBelow: "md", cell: (admin) => <span className="block max-w-xs">{describeRoles(admin.roles, orgName)}</span> },
    {
      id: "mfa",
      header: "Two-step sign-in",
      hideBelow: "sm",
      cell: (admin) =>
        admin.mfaEnabled || admin.passkeys > 0 ? (
          <Badge tone="pass" icon={ShieldCheck}>
            On
          </Badge>
        ) : (
          <Badge tone="warn" icon={ShieldOff}>
            Off
          </Badge>
        ),
    },
    {
      id: "lastLogin",
      header: "Last signed in",
      hideBelow: "lg",
      cell: (admin) => <span className="whitespace-nowrap text-muted">{admin.lastLoginAt ? relativeTime(admin.lastLoginAt) : "Never"}</span>,
    },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (admin) => (
        <span className="inline-flex items-center gap-1">
          <IconButton icon={Settings2} label={`Manage ${admin.name || admin.email}`} onClick={() => open(admin)} />
          {admin.id === me.admin.id ? null : (
            <IconButton icon={Trash2} tone="danger" label={`Remove ${admin.name || admin.email}`} onClick={() => setDeleting(admin)} />
          )}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        icon={Users}
        title="Administrators"
        description="People who can sign in to this panel, and how much each of them may manage. They are separate from mailbox users."
        actions={
          allowed ? (
            <Button icon={Plus} onClick={() => setCreating(true)}>
              Add administrator
            </Button>
          ) : undefined
        }
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Your role does not include managing administrators." />
        </Card>
      ) : (
        <ListCard
          query={list}
          controls={controls}
          columns={columns}
          rowKey={(admin) => admin.id}
          caption="Administrators"
          searchLabel="Search administrators"
          empty={
            <EmptyState icon={Users} title="No administrators to show">
              Add someone to share the work of running this server.
            </EmptyState>
          }
        />
      )}

      <Dialog open={creating} onClose={() => setCreating(false)} title="Add an administrator">
        {creating ? (
          <CreateAdminForm
            organizations={organizations}
            allowOwner={isOwner(me.roles)}
            onCancel={() => setCreating(false)}
            onCreated={(admin) => {
              setCreating(false);
              toast(`${admin.name || admin.email} can now sign in.`);
              list.reload();
            }}
          />
        ) : null}
      </Dialog>

      <Dialog
        open={current !== null}
        onClose={() => setManagingId(null)}
        title={current ? current.name || current.email : "Administrator"}
        description={current?.email}
      >
        {current ? (
          <AdminManager
            key={current.id}
            admin={current}
            isSelf={current.id === me.admin.id}
            organizations={organizations}
            allowOwner={isOwner(me.roles)}
            onChanged={(admin) => {
              setManaged(admin);
              list.reload();
              // Your own name is shown in the top bar.
              if (admin.id === me.admin.id) void refresh();
            }}
          />
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Remove this administrator?"
        confirmLabel="Remove administrator"
        onConfirm={async () => {
          if (!deleting) return;
          await api.admins.remove(deleting.id);
          toast(`${deleting.name || deleting.email} was removed.`);
          list.reload();
        }}
      >
        <strong>{deleting?.name || deleting?.email}</strong> ({deleting?.email}) will be signed out and will no longer be able to open this
        panel. Their API tokens stop working. Mailboxes and domains are not affected.
      </ConfirmDialog>
    </>
  );
}

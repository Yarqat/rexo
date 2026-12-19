"use client";

import { Building2, FingerprintPattern, FlaskConical, Pencil, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { ConfirmDialog, Dialog } from "@/components/dialog";
import { SsoProviderForm } from "@/components/identity/sso-provider-form";
import { DeniedState, EmptyState, ErrorState, LoadingState } from "@/components/states";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, FormError, Notice, PageHeader, Switch } from "@/components/ui";
import { api } from "@/lib/api";
import type { Admin, SsoKind, SsoProvider, SsoSettings, SsoTestResult } from "@/lib/api/types";
import { useAction, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";

const KIND_LABEL: Record<SsoKind, string> = { oidc: "OpenID Connect", ldap: "LDAP directory" };

function ProviderCard({ provider, onEdit, onChanged }: { provider: SsoProvider; onEdit: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [result, setResult] = useState<SsoTestResult | null>(null);
  const toggle = useAction(api.sso.updateProvider);
  const test = useAction(api.sso.testProvider);

  const setEnabled = async (enabled: boolean) => {
    const done = await toggle.run(provider.id, { enabled });
    if (done.ok) {
      toast(enabled ? `${provider.name} is on the sign-in page.` : `${provider.name} is no longer offered for sign-in.`);
      onChanged();
    }
  };

  const runTest = async () => {
    setResult(null);
    const done = await test.run(provider.id);
    if (done.ok) setResult(done.value);
  };

  return (
    <Card>
      <CardHeader
        title={provider.name}
        description={
          provider.kind === "oidc"
            ? (provider.oidc?.issuer ?? KIND_LABEL.oidc)
            : (provider.ldap?.url ?? KIND_LABEL.ldap)
        }
        actions={<Badge tone="sky">{KIND_LABEL[provider.kind]}</Badge>}
      />
      <div className="flex flex-col gap-4 p-5">
        <Switch
          label="Offered on the sign-in page"
          checked={provider.enabled}
          busy={toggle.busy}
          onChange={(value) => void setEnabled(value)}
        />
        <p className="prose-body text-sm text-muted">
          {provider.autoProvision.enabled
            ? "People without an administrator account here get one the first time they sign in."
            : "Only people who already have an administrator account here, with the same email address, can sign in."}
        </p>
        {result ? (
          <Notice tone={result.ok ? "pass" : "danger"} title={result.ok ? "The connection works" : "The connection did not work"}>
            {result.message}
          </Notice>
        ) : null}
        <FormError error={toggle.error ?? test.error} />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={Pencil} onClick={onEdit}>
            Change settings
          </Button>
          <Button variant="outline" icon={FlaskConical} busy={test.busy} onClick={() => void runTest()}>
            Test the connection
          </Button>
          <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirmDelete(true)}>
            Delete
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${provider.name}?`}
        confirmLabel="Delete provider"
        onConfirm={async () => {
          await api.sso.removeProvider(provider.id);
          toast(`${provider.name} was deleted.`);
          onChanged();
        }}
      >
        Administrators will no longer be able to sign in through <strong>{provider.name}</strong>. Their accounts stay; they can still sign
        in with a password unless single sign-on is required.
      </ConfirmDialog>
    </Card>
  );
}

function RequireSsoCard({ settings, providers, onSaved }: { settings: SsoSettings; providers: SsoProvider[]; onSaved: () => void }) {
  const toast = useToast();
  const me = useMe();
  const owners = useQuery("sso-owners", () => api.admins.list({ pageSize: 100 }));
  const [requireSso, setRequireSso] = useState(settings.requireSso);
  const [breakGlass, setBreakGlass] = useState<string[]>(settings.breakGlassAdminIds);
  const save = useAction(api.sso.updateSettings);
  const activeOwners: Admin[] = (owners.data?.items ?? []).filter((admin) => !admin.disabled && admin.roles.some((r) => r.role === "owner"));
  const hasEnabledProvider = providers.some((p) => p.enabled);
  const unchanged =
    requireSso === settings.requireSso &&
    breakGlass.length === settings.breakGlassAdminIds.length &&
    breakGlass.every((id) => settings.breakGlassAdminIds.includes(id));
  const problem =
    requireSso && !hasEnabledProvider
      ? "Turn on at least one provider first, or nobody could sign in."
      : requireSso && breakGlass.length === 0
        ? "Choose at least one owner who can still sign in with a password, in case the provider is down."
        : null;

  const submit = async () => {
    if (problem) return;
    const result = await save.run({ requireSso, breakGlassAdminIds: breakGlass });
    if (result.ok) {
      toast(result.value.requireSso ? "Single sign-on is now required." : "Administrators can sign in with a password again.");
      onSaved();
    }
  };

  return (
    <Card>
      <CardHeader
        title="Require single sign-on"
        description="Make every administrator sign in through your provider, so leaving the company or losing access there also ends access here."
        actions={settings.requireSso ? <Badge tone="pass">Required</Badge> : <Badge tone="neutral">Not required</Badge>}
      />
      <div className="flex flex-col gap-5 p-5">
        <Switch
          label="Require single sign-on for administrators"
          description="Password and passkey sign-in stop working, except for the emergency accounts chosen below. API tokens keep working."
          checked={requireSso}
          onChange={setRequireSso}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold">Emergency accounts</legend>
          <p className="prose-body text-sm text-muted">
            Owners who can still sign in with their password (and second step) if the provider stops working. Keep at least one.
          </p>
          {owners.error ? (
            <ErrorState error={owners.error} onRetry={owners.reload} compact />
          ) : owners.loading ? (
            <LoadingState label="Loading owners" compact />
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line-strong">
              {activeOwners.map((admin) => {
                const checked = breakGlass.includes(admin.id);
                return (
                  <li key={admin.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-[0.95rem] hover:bg-blush/60">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setBreakGlass(checked ? breakGlass.filter((id) => id !== admin.id) : [...breakGlass, admin.id])}
                        className="size-4 accent-[var(--brand)]"
                      />
                      <span className="min-w-0 truncate">
                        {admin.name} <span className="text-muted">({admin.email})</span>
                        {admin.id === me.admin.id ? <span className="text-muted"> · you</span> : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>
        {problem ? <Notice tone="warn" icon={ShieldAlert}>{problem}</Notice> : null}
        <FormError error={save.error} />
        <div>
          <Button busy={save.busy} disabled={unchanged || problem !== null} onClick={() => void submit()}>
            Save
          </Button>
        </div>
      </div>
    </Card>
  );
}

export default function SsoPage() {
  const me = useMe();
  const allowed = can(me.roles, "sso");
  const providers = useQuery(allowed ? "sso-providers" : null, () => api.sso.providers());
  const settings = useQuery(allowed ? "sso-settings" : null, () => api.sso.settings());
  const [editing, setEditing] = useState<{ kind: SsoKind; provider: SsoProvider | null } | null>(null);
  const toast = useToast();

  const header = (
    <PageHeader
      icon={FingerprintPattern}
      tone="violet"
      title="Single sign-on"
      description="Let administrators sign in to this panel with their company account, through an OpenID Connect provider or an LDAP directory. Mailbox users are not affected."
      actions={
        allowed ? (
          <>
            <Button variant="outline" icon={Plus} onClick={() => setEditing({ kind: "oidc", provider: null })}>
              Add OpenID Connect
            </Button>
            <Button variant="outline" icon={Plus} onClick={() => setEditing({ kind: "ldap", provider: null })}>
              Add LDAP directory
            </Button>
          </>
        ) : undefined
      }
    />
  );

  if (!allowed) {
    return (
      <>
        {header}
        <Card>
          <DeniedState what="Only the server owner can set up single sign-on." />
        </Card>
      </>
    );
  }

  const reloadAll = () => {
    providers.reload();
    settings.reload();
  };

  return (
    <>
      {header}
      <div className="flex flex-col gap-6">
        <section aria-label="Providers" className="flex flex-col gap-4">
          {providers.error ? (
            <Card>
              <ErrorState error={providers.error} onRetry={providers.reload} />
            </Card>
          ) : providers.loading || !providers.data ? (
            <Card>
              <LoadingState />
            </Card>
          ) : providers.data.items.length === 0 ? (
            <Card>
              <EmptyState
                icon={Building2}
                tone="violet"
                title="No sign-in providers yet"
                action={
                  <>
                    <Button icon={Plus} onClick={() => setEditing({ kind: "oidc", provider: null })}>
                      Add OpenID Connect
                    </Button>
                    <Button variant="outline" icon={Plus} onClick={() => setEditing({ kind: "ldap", provider: null })}>
                      Add LDAP directory
                    </Button>
                  </>
                }
              >
                OpenID Connect works with most company sign-in services. Use LDAP for an in-house directory.
              </EmptyState>
            </Card>
          ) : (
            providers.data.items.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                onEdit={() => setEditing({ kind: provider.kind, provider })}
                onChanged={reloadAll}
              />
            ))
          )}
        </section>

        {settings.error ? (
          <Card>
            <ErrorState error={settings.error} onRetry={settings.reload} />
          </Card>
        ) : settings.data && providers.data ? (
          <RequireSsoCard
            key={JSON.stringify(settings.data)}
            settings={settings.data}
            providers={providers.data.items}
            onSaved={settings.reload}
          />
        ) : null}
      </div>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        size="lg"
        title={
          editing?.provider
            ? `Change ${editing.provider.name}`
            : editing?.kind === "ldap"
              ? "Add an LDAP directory"
              : "Add an OpenID Connect provider"
        }
      >
        {editing ? (
          <SsoProviderForm
            key={editing.provider?.id ?? editing.kind}
            kind={editing.kind}
            provider={editing.provider}
            onCancel={() => setEditing(null)}
            onSaved={(saved) => {
              toast(editing.provider ? `${saved.name} was saved.` : `${saved.name} was added. Test the connection before relying on it.`);
              setEditing(null);
              reloadAll();
            }}
          />
        ) : null}
      </Dialog>
    </>
  );
}

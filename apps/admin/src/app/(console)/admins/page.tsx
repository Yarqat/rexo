"use client";

import { Info, Pencil, Plus, ShieldCheck, ShieldOff, Trash2, Users } from "lucide-react";
import { useId, useState } from "react";
import { useAuth, useMe } from "@/components/auth";
import { ConfirmDialog, Dialog } from "@/components/dialog";
import { useScope } from "@/components/shell";
import { DeniedState, EmptyState, LoadingState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, FormError, IconButton, Notice, PageHeader, PasswordField, SelectField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { Admin, Organization, Role, RoleGrant } from "@/lib/api/types";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { ROLE_HELP, ROLE_LABEL, can, describeRoles, isOwner } from "@/lib/permissions";
import { checkEmail, checkPassword, collect, required } from "@/lib/validate";

type Field = "name" | "email" | "password" | "organizationId" | "domainIds";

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
                  <span className="min-w-0 truncate">{domain.name}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {error ? (
        <p id={`${groupId}-error`} className="mt-1.5 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

function AdminForm({
  admin,
  organizations,
  allowOwner,
  onSaved,
  onCancel,
}: {
  /** The administrator being edited, or undefined to create one. */
  admin?: Admin;
  organizations: Organization[];
  allowOwner: boolean;
  onSaved: (admin: Admin, created: boolean) => void;
  onCancel: () => void;
}) {
  const first = admin?.roles[0];
  const roleOptions: Role[] = allowOwner ? ["owner", "org_admin", "domain_admin"] : ["org_admin", "domain_admin"];
  const [name, setName] = useState(admin?.name ?? "");
  const [email, setEmail] = useState(admin?.email ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>(first && roleOptions.includes(first.role) ? first.role : "org_admin");
  const [organizationId, setOrganizationId] = useState(first?.organizationId ?? (organizations.length === 1 ? organizations[0].id : ""));
  const [domainIds, setDomainIds] = useState<string[]>(first?.domainIds ?? []);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});

  const save = useAction(async (roles: RoleGrant[]) =>
    admin
      ? api.admins.update(admin.id, { name: name.trim(), roles })
      : api.admins.create({ name: name.trim(), email: email.trim().toLowerCase(), password, roles }),
  );

  const submit = async () => {
    const checked = collect<Field>({
      name: required(name, "their name"),
      email: admin ? null : checkEmail(email, "their email address"),
      password: admin ? null : checkPassword(password),
      organizationId: role === "owner" || organizationId ? null : "Choose an organisation.",
      domainIds: role !== "domain_admin" || domainIds.length > 0 ? null : "Choose at least one domain.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const grant: RoleGrant =
      role === "owner"
        ? { role, organizationId: null, domainIds: [] }
        : { role, organizationId, domainIds: role === "domain_admin" ? domainIds : [] };
    const result = await save.run([grant]);
    if (result.ok) onSaved(result.value, !admin);
  };

  const fieldError = (field: Field) => errors[field] ?? save.error?.fields[field];

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {admin && admin.roles.length > 1 ? (
        <Notice tone="warn" icon={Info} title="This administrator has more than one role">
          Saving replaces all of them with the single role chosen below.
        </Notice>
      ) : null}
      <TextField label="Name" value={name} onChange={setName} autoComplete="off" error={fieldError("name")} />
      <TextField
        label="Email address"
        type="email"
        value={email}
        onChange={setEmail}
        disabled={Boolean(admin)}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={fieldError("email")}
        hint={admin ? "The sign-in address cannot be changed. Create a new administrator instead." : "They sign in to this panel with it."}
      />
      {!admin ? (
        <PasswordField
          label="Password"
          value={password}
          onChange={setPassword}
          canGenerate
          error={fieldError("password")}
          hint="At least 12 characters. Pass it on safely; it is not shown again after you save."
        />
      ) : null}
      <SelectField
        label="Role"
        value={role}
        onChange={(value) => setRole(value as Role)}
        options={roleOptions.map((option) => ({ value: option, label: ROLE_LABEL[option] }))}
        hint={ROLE_HELP[role]}
      />
      {role !== "owner" ? (
        <SelectField
          label="Organisation"
          value={organizationId}
          onChange={(value) => {
            setOrganizationId(value);
            setDomainIds([]);
          }}
          placeholder="Choose an organisation"
          options={organizations.map((org) => ({ value: org.id, label: org.name }))}
          error={fieldError("organizationId")}
        />
      ) : null}
      {role === "domain_admin" ? (
        <DomainChecklist organizationId={organizationId} selected={domainIds} onChange={setDomainIds} error={fieldError("domainIds")} />
      ) : null}
      <FormError error={save.error} known={["name", "email", "password", "organizationId", "domainIds"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={save.busy}>
          {admin ? "Save changes" : "Add administrator"}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={save.busy}>
          Cancel
        </Button>
      </div>
    </form>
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
  const [editing, setEditing] = useState<Admin | null>(null);
  const [deleting, setDeleting] = useState<Admin | null>(null);

  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined };
  const list = useQuery(allowed ? `admins:${JSON.stringify(params)}` : null, () => api.admins.list(params));

  const columns: Column<Admin>[] = [
    {
      id: "name",
      header: "Administrator",
      cell: (admin) => (
        <div className="min-w-0">
          <p className="flex max-w-[60vw] items-center gap-2 font-semibold sm:max-w-xs">
            <span className="truncate">{admin.name || admin.email}</span>
            {admin.id === me.admin.id ? <Badge tone="brand">You</Badge> : null}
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
        admin.mfaEnabled ? (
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
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (admin) => (
        <span className="inline-flex items-center gap-1">
          <IconButton icon={Pencil} label={`Edit ${admin.name || admin.email}`} onClick={() => setEditing(admin)} />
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
          <AdminForm
            organizations={organizations}
            allowOwner={isOwner(me.roles)}
            onCancel={() => setCreating(false)}
            onSaved={(admin) => {
              setCreating(false);
              toast(`${admin.name || admin.email} can now sign in.`);
              list.reload();
            }}
          />
        ) : null}
      </Dialog>

      <Dialog open={editing !== null} onClose={() => setEditing(null)} title={editing ? `Edit ${editing.name || editing.email}` : "Edit"}>
        {editing ? (
          <AdminForm
            key={editing.id}
            admin={editing}
            organizations={organizations}
            allowOwner={isOwner(me.roles)}
            onCancel={() => setEditing(null)}
            onSaved={(admin) => {
              setEditing(null);
              toast(`Changes to ${admin.name || admin.email} saved.`);
              list.reload();
              // Editing yourself can change your own name or role.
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
        panel. Mailboxes and domains are not affected.
      </ConfirmDialog>
    </>
  );
}

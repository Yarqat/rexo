"use client";

import { KeyRound, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, Dialog } from "@/components/dialog";
import { EmptyState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { useToast } from "@/components/toast";
import { Badge, Button, CopyValue, FormError, IconButton, Notice, PageHeader, PasswordField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { ApiToken, CreatedApiToken } from "@/lib/api/types";
import { dayBoundary, formatDate, relativeTime } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { collect, required } from "@/lib/validate";

function isExpired(token: ApiToken): boolean {
  return token.expiresAt !== null && new Date(token.expiresAt).getTime() < Date.now();
}

/** Two stages in one window: the form, then the secret shown exactly once. */
function CreateToken({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [expires, setExpires] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [errors, setErrors] = useState<Partial<Record<"name" | "expiresAt" | "currentPassword", string>>>({});
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  const create = useAction(api.tokens.create);
  const today = new Date().toISOString().slice(0, 10);

  const submit = async () => {
    const checked = collect({
      name: required(name, "a name that says what this token is for"),
      expiresAt: expires && expires < today ? "Choose today or a later date, or leave it empty." : null,
      currentPassword: currentPassword ? null : "Enter your current password.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    // A token can do whatever you can, so the API asks for your password again before making one.
    const result = await create.run({
      name: name.trim(),
      expiresAt: expires ? dayBoundary(expires, "end") : undefined,
      currentPassword,
    });
    if (result.ok) {
      setCurrentPassword("");
      setCreated(result.value);
      onCreated();
    }
  };

  if (created) {
    return (
      <div className="flex flex-col gap-5">
        <Notice tone="warn" icon={TriangleAlert} title="Copy this token now">
          This is the only time it is shown. If you lose it, delete the token and create a new one.
        </Notice>
        <CopyValue label={`Token for ${created.name}`} value={created.token} copyLabel="Copy the token" />
        <p className="prose-body text-sm text-muted">
          Send it with each request in a header: <code className="break-all font-mono text-xs text-ink">Authorization: Bearer &lt;token&gt;</code>
          . It acts with your own role, so it can do whatever you can.
        </p>
        <div>
          <Button onClick={onClose}>I have copied it</Button>
        </div>
      </div>
    );
  }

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
        label="Name"
        value={name}
        onChange={setName}
        placeholder="Billing system"
        autoComplete="off"
        error={errors.name ?? create.error?.fields.name}
        hint="So you can tell later which program uses it."
      />
      <TextField
        label="Stops working after"
        type="date"
        value={expires}
        onChange={setExpires}
        min={today}
        optional
        error={errors.expiresAt ?? create.error?.fields.expiresAt}
        hint="The token works until the end of that day. Leave empty for a token that works until you delete it."
      />
      <PasswordField
        label="Your current password"
        value={currentPassword}
        onChange={setCurrentPassword}
        autoComplete="current-password"
        error={errors.currentPassword ?? create.error?.fields.currentPassword}
        hint="A token can do whatever you can, so your password is asked for again."
      />
      <FormError error={create.error} known={["name", "expiresAt", "currentPassword"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={create.busy}>
          Create token
        </Button>
        <Button variant="ghost" onClick={onClose} disabled={create.busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export default function TokensPage() {
  const toast = useToast();
  const controls = useListControls();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ApiToken | null>(null);

  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined };
  const list = useQuery(`tokens:${JSON.stringify(params)}`, () => api.tokens.list(params));

  const columns: Column<ApiToken>[] = [
    {
      id: "name",
      header: "Token",
      cell: (token) => (
        <div className="min-w-0">
          <p className="max-w-[60vw] truncate font-semibold sm:max-w-xs">{token.name}</p>
          <p className="font-mono text-xs text-muted">{token.prefix}…</p>
          <p className="mt-0.5 text-[0.8125rem] text-muted sm:hidden">
            {token.lastUsedAt ? `Last used ${relativeTime(token.lastUsedAt)}` : "Never used"}
          </p>
        </div>
      ),
    },
    { id: "created", header: "Created", hideBelow: "md", cell: (token) => <span className="text-muted">{formatDate(token.createdAt)}</span> },
    {
      id: "used",
      header: "Last used",
      hideBelow: "sm",
      cell: (token) => <span className="text-muted">{token.lastUsedAt ? relativeTime(token.lastUsedAt) : "Never"}</span>,
    },
    {
      id: "expires",
      header: "Expires",
      cell: (token) =>
        token.expiresAt === null ? (
          <span className="text-muted">Never</span>
        ) : isExpired(token) ? (
          <Badge tone="danger">Expired</Badge>
        ) : (
          <span className="whitespace-nowrap">{formatDate(token.expiresAt)}</span>
        ),
    },
    {
      id: "actions",
      header: "Delete",
      align: "right",
      cell: (token) => <IconButton icon={Trash2} tone="danger" label={`Delete token ${token.name}`} onClick={() => setDeleting(token)} />,
    },
  ];

  return (
    <>
      <PageHeader
        icon={KeyRound}
        tone="sun"
        title="API tokens"
        description="A token lets another program, such as a billing system or a script, manage this server with your permissions and without your password. You see only your own tokens here. Your tokens are deleted if another administrator changes your password, roles or two-step sign-in, or turns your account off."
        actions={
          <Button icon={Plus} onClick={() => setCreating(true)}>
            New token
          </Button>
        }
      />
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(token) => token.id}
        caption="API tokens"
        searchLabel="Search tokens"
        empty={
          <EmptyState
            icon={KeyRound}
            tone="sun"
            title="No API tokens"
            action={
              <Button icon={Plus} onClick={() => setCreating(true)}>
                New token
              </Button>
            }
          >
            You only need one if another program should create mailboxes or domains for you.
          </EmptyState>
        }
      />

      <Dialog open={creating} onClose={() => setCreating(false)} title="New API token">
        {creating ? <CreateToken onCreated={() => list.reload()} onClose={() => setCreating(false)} /> : null}
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this token?"
        confirmLabel="Delete token"
        onConfirm={async () => {
          if (!deleting) return;
          await api.tokens.remove(deleting.id);
          toast(`Token “${deleting.name}” was deleted.`);
          list.reload();
        }}
      >
        Any program still using <strong>{deleting?.name || "this token"}</strong> will be refused from now on. This cannot be undone.
      </ConfirmDialog>
    </>
  );
}

"use client";

import { KeyRound, Mail, Plus, Trash2, UserRoundCheck } from "lucide-react";
import { useId, useState } from "react";
import { api } from "@/lib/api";
import type { CampaignPerson, CampaignSignIn } from "@/lib/api/campaign-access";
import { relativeTime } from "@/lib/format";
import { useAction, useDebounced, useListControls, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import { checkEmail, checkPassword, collect, required } from "@/lib/validate";
import { useMe } from "../auth";
import { ConfirmDialog, FormDialog } from "../dialog";
import { useScope } from "../shell";
import { DeniedState, EmptyState } from "../states";
import { ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Badge, Button, Card, FormError, IconButton, PageHeader, PasswordField, SelectField, TextField, cx } from "../ui";
import { useOrgChoice } from "./common";

const SIGN_IN: Record<CampaignSignIn, { label: string; help: string }> = {
  mailbox: {
    label: "Mailbox sign-in",
    help: "They sign in with their mailbox address and the password they already use for email. They change it in webmail.",
  },
  separate: {
    label: "Separate sign-in",
    help: "A new sign-in just for campaigns, with its own password. For someone without a mailbox here, such as an agency.",
  },
};

function SignInBadge({ kind }: { kind: CampaignSignIn }) {
  return kind === "mailbox" ? (
    <Badge tone="sky" icon={Mail}>
      {SIGN_IN.mailbox.label}
    </Badge>
  ) : (
    <Badge tone="violet" icon={KeyRound}>
      {SIGN_IN.separate.label}
    </Badge>
  );
}

/** Radio cards for how the person signs in, each with its explanation. */
function SignInChoice({ value, onChange }: { value: CampaignSignIn; onChange: (kind: CampaignSignIn) => void }) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-sm font-semibold">How they sign in</legend>
      <div className="flex flex-col gap-2">
        {(Object.keys(SIGN_IN) as CampaignSignIn[]).map((kind) => (
          <label
            key={kind}
            className={cx(
              "flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3",
              value === kind ? "border-brand bg-brand-tint/40" : "border-line-strong hover:border-ink/40",
            )}
          >
            <input
              type="radio"
              name={name}
              value={kind}
              checked={value === kind}
              onChange={() => onChange(kind)}
              className="mt-1 size-4 shrink-0 accent-[var(--brand)]"
            />
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{kind === "mailbox" ? "With their mailbox" : "With a separate sign-in"}</span>
              <span className="prose-body block text-sm text-muted">{SIGN_IN[kind].help}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A mailbox in the chosen organisation, found by typing part of the address or name. */
function MailboxChoice({
  organizationId,
  value,
  onChange,
  error,
}: {
  organizationId: string;
  value: string;
  onChange: (id: string) => void;
  error?: string;
}) {
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const list = useQuery(organizationId ? `campaign-people-mailboxes:${organizationId}:${q}` : null, () =>
    api.mailboxes.list({ organizationId, pageSize: 100, q: q || undefined }),
  );
  const options = (list.data?.items ?? []).map((m) => ({
    value: m.id,
    label: m.displayName ? `${m.displayName} (${m.address})` : m.address,
  }));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <TextField label="Find a mailbox" value={search} onChange={setSearch} placeholder="Part of the address or name" />
      <SelectField
        label="Mailbox"
        value={value}
        onChange={onChange}
        options={options}
        placeholder={list.loading ? "Loading mailboxes" : options.length ? "Choose a mailbox" : "No mailboxes found"}
        error={error ?? list.error?.message}
      />
    </div>
  );
}

type GiveField = "mailboxId" | "name" | "email" | "password";

function GiveAccessDialog({ open, onClose, onGiven }: { open: boolean; onClose: () => void; onGiven: (person: CampaignPerson) => void }) {
  const org = useOrgChoice();
  const [kind, setKind] = useState<CampaignSignIn>("mailbox");
  const [mailboxId, setMailboxId] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Partial<Record<GiveField, string>>>({});
  const grant = useAction(api.campaignAccess.grant);

  const close = () => {
    setMailboxId("");
    setName("");
    setEmail("");
    setPassword("");
    setErrors({});
    onClose();
  };

  const submit = async () => {
    const checked =
      kind === "mailbox"
        ? collect<GiveField>({ mailboxId: mailboxId ? null : "Choose the mailbox.", name: null, email: null, password: null })
        : collect<GiveField>({ mailboxId: null, name: required(name, "their name"), email: checkEmail(email), password: checkPassword(password) });
    setErrors(checked.errors);
    if (!checked.ok || org.missing) return;
    const organizationId = org.organizationId || undefined;
    const result = await grant.run(
      kind === "mailbox"
        ? { signIn: "mailbox", mailboxId, organizationId }
        : { signIn: "separate", name: name.trim(), email: email.trim().toLowerCase(), password, organizationId },
    );
    if (result.ok) {
      onGiven(result.value);
      close();
    }
  };

  const fieldError = (field: GiveField) => errors[field] ?? grant.error?.fields[field];

  return (
    <FormDialog
      open={open}
      onClose={close}
      onSubmit={() => void submit()}
      title="Give someone campaign access"
      description="They can use campaigns in this organisation: lists, templates, sending and reports. Nothing else in the admin panel."
      submitLabel="Give access"
      busy={grant.busy}
    >
      {org.picker}
      <SignInChoice value={kind} onChange={setKind} />
      {kind === "mailbox" ? (
        org.organizationId ? (
          <MailboxChoice organizationId={org.organizationId} value={mailboxId} onChange={setMailboxId} error={fieldError("mailboxId")} />
        ) : null
      ) : (
        <>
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
            hint="They sign in to the admin panel with it."
          />
          <PasswordField
            label="Password"
            value={password}
            onChange={setPassword}
            canGenerate
            error={fieldError("password")}
            hint="At least 10 characters. Pass it on safely; they can change it after signing in."
          />
        </>
      )}
      <FormError error={grant.error} known={["mailboxId", "name", "email", "password", "organizationId"]} />
    </FormDialog>
  );
}

/** Campaigns, People: who may use campaigns, for the owner and organisation administrators. */
export function CampaignPeoplePanel() {
  const me = useMe();
  const toast = useToast();
  const { organizationId, organizations } = useScope();
  const allowed = can(me.roles, "campaigns.manage");
  const controls = useListControls();
  const [giving, setGiving] = useState(false);
  const [removing, setRemoving] = useState<CampaignPerson | null>(null);
  const [deleteAccount, setDeleteAccount] = useState(true);

  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined, organizationId: organizationId || undefined };
  const list = useQuery(allowed ? `campaign-people:${JSON.stringify(params)}` : null, () => api.campaignAccess.list(params));
  const manyOrgs = organizations.length > 1;

  const columns: Column<CampaignPerson>[] = [
    {
      id: "person",
      header: "Person",
      cell: (p) => (
        <div className="min-w-0">
          <p className="flex max-w-[60vw] flex-wrap items-center gap-2 font-semibold sm:max-w-xs">
            <span className="truncate">{p.name || p.email}</span>
            {p.disabled ? <Badge tone="neutral">Turned off</Badge> : null}
          </p>
          <p className="max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{p.email}</p>
          {manyOrgs ? <p className="text-[0.8125rem] text-muted">{p.organizationName}</p> : null}
        </div>
      ),
    },
    { id: "signIn", header: "How they sign in", hideBelow: "sm", cell: (p) => <SignInBadge kind={p.signIn} /> },
    {
      id: "lastLogin",
      header: "Last signed in",
      hideBelow: "md",
      cell: (p) => <span className="whitespace-nowrap text-muted">{p.lastLoginAt ? relativeTime(p.lastLoginAt) : "Never"}</span>,
    },
    {
      id: "actions",
      header: "Remove",
      align: "right",
      cell: (p) => (
        <IconButton
          icon={Trash2}
          tone="danger"
          label={`Remove campaign access from ${p.name || p.email}`}
          onClick={() => {
            setDeleteAccount(true);
            setRemoving(p);
          }}
        />
      ),
    },
  ];

  const removingLabel = removing ? removing.name || removing.email : "";
  // A separate sign-in with nothing else to do here: ask whether it goes too.
  const askToDelete = removing?.signIn === "separate" && !removing.otherAccess;

  return (
    <>
      <PageHeader
        icon={UserRoundCheck}
        tone="mint"
        title="Who can use campaigns"
        description="People you let use campaigns without making them administrators. They see only Campaigns and their own account, and cannot change sending domains or give access to others."
        actions={
          allowed ? (
            <Button icon={Plus} onClick={() => setGiving(true)}>
              Give access
            </Button>
          ) : undefined
        }
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Only the server owner and organisation administrators decide who can use campaigns." />
        </Card>
      ) : (
        <ListCard
          query={list}
          controls={controls}
          columns={columns}
          rowKey={(p) => `${p.adminId}:${p.organizationId}`}
          caption="People with campaign access"
          searchLabel="Search people"
          empty={
            <EmptyState
              icon={UserRoundCheck}
              tone="mint"
              title="Only administrators can use campaigns"
              action={
                <Button icon={Plus} onClick={() => setGiving(true)}>
                  Give access
                </Button>
              }
            >
              Give someone access with their mailbox, or with a separate sign-in, so they can run newsletters without managing anything
              else.
            </EmptyState>
          }
        />
      )}

      <GiveAccessDialog
        open={giving}
        onClose={() => setGiving(false)}
        onGiven={(person) => {
          toast(
            person.signIn === "mailbox"
              ? `${person.name || person.email} can now sign in with their mailbox and use campaigns.`
              : `${person.name || person.email} can now sign in and use campaigns.`,
          );
          list.reload();
        }}
      />

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Remove campaign access?"
        confirmLabel="Remove access"
        onConfirm={async () => {
          if (!removing) return;
          const result = await api.campaignAccess.revoke(removing.adminId, {
            organizationId: removing.organizationId,
            deleteAccount: askToDelete && deleteAccount,
          });
          toast(
            result.accountDeleted
              ? `${removingLabel} can no longer use campaigns, and their sign-in was deleted.`
              : `${removingLabel} can no longer use campaigns.`,
          );
          list.reload();
        }}
      >
        <p>
          <strong>{removingLabel}</strong> ({removing?.email}) is signed out at once and can no longer use campaigns
          {manyOrgs && removing ? ` in ${removing.organizationName}` : ""}. Lists, templates and campaigns they made stay.
        </p>
        {removing?.signIn === "mailbox" ? (
          <p className="mt-2">Their mailbox is not affected.</p>
        ) : askToDelete ? (
          <label className="mt-3 flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={deleteAccount}
              onChange={(event) => setDeleteAccount(event.target.checked)}
              className="mt-1 size-4 shrink-0 accent-[var(--brand)]"
            />
            <span>Also delete their sign-in. They have no other access, so it would be of no use to them.</span>
          </label>
        ) : (
          <p className="mt-2">They keep their other access to the admin panel.</p>
        )}
      </ConfirmDialog>
    </>
  );
}

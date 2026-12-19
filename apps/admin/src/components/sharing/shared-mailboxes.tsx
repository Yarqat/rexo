"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Info, Mails, Plus, SendHorizontal, Trash2, UserPlus } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { DeletedSharedMailbox, Domain, Rights, SharedMailbox, SharedMailboxDetail, SharedMailboxMember } from "@/lib/api/types";
import { NOT_MEASURED, formatCount, formatMb, plural } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { describeRights, hasAnyRight, NO_RIGHTS } from "@/lib/sharing";
import { checkEmail, checkLocalPart, checkQuotaMb, collect } from "@/lib/validate";
import { ConfirmDialog, Dialog } from "../dialog";
import { useDomainOptions } from "../mailboxes";
import { useScope } from "../shell";
import { EmptyState } from "../states";
import { FilterSelect, ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, CopyButton, FormError, IconButton, LinkButton, Notice, SelectField, Switch, TextField } from "../ui";
import { RightsEditor } from "./rights";

type CreateField = "domainId" | "localPart" | "displayName" | "quotaMb";

function SharedMailboxCreateForm({
  domains,
  onCreated,
  onCancel,
}: {
  domains: Domain[];
  onCreated: (shared: SharedMailboxDetail) => void;
  onCancel: () => void;
}) {
  const initial = domains.length === 1 ? domains[0] : undefined;
  const [domainId, setDomainId] = useState(initial?.id ?? "");
  const [localPart, setLocalPart] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [quota, setQuota] = useState(String(initial?.defaultQuotaMb ?? 1024));
  const [quotaTouched, setQuotaTouched] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<CreateField, string>>>({});
  const create = useAction(api.sharedMailboxes.create);
  const domain = domains.find((d) => d.id === domainId);

  const submit = async () => {
    const checked = collect<CreateField>({
      domainId: domain ? null : "Choose the domain for this mailbox.",
      localPart: checkLocalPart(localPart),
      displayName: displayName.trim().length > 120 ? "Use 120 characters or fewer." : null,
      quotaMb: checkQuotaMb(quota),
    });
    setErrors(checked.errors);
    if (!checked.ok || !domain) return;
    const result = await create.run({
      domainId: domain.id,
      localPart: localPart.trim().toLowerCase(),
      displayName: displayName.trim(),
      quotaMb: Number(quota),
    });
    if (result.ok) onCreated(result.value);
  };

  const fieldError = (field: CreateField) => errors[field] ?? create.error?.fields[field];

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {domains.length > 1 ? (
        <SelectField
          label="Domain"
          value={domainId}
          onChange={(value) => {
            setDomainId(value);
            const next = domains.find((d) => d.id === value);
            if (next && !quotaTouched) setQuota(String(next.defaultQuotaMb));
          }}
          placeholder="Choose a domain"
          options={domains.map((d) => ({ value: d.id, label: d.displayName }))}
          error={fieldError("domainId")}
        />
      ) : null}
      <TextField
        label="Email address"
        value={localPart}
        onChange={setLocalPart}
        placeholder="support"
        suffix={domain ? `@${domain.name}` : "@ choose a domain"}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={fieldError("localPart")}
        hint="Nobody signs in to a shared mailbox. You choose who can open it and send from it on the next screen."
      />
      <TextField
        label="Name"
        value={displayName}
        onChange={setDisplayName}
        placeholder="Customer support"
        autoComplete="off"
        optional
        error={fieldError("displayName")}
        hint="Shown to people who receive mail from this address."
      />
      <TextField
        label="Space"
        value={quota}
        onChange={(value) => {
          setQuota(value);
          setQuotaTouched(true);
        }}
        inputMode="numeric"
        suffix="MB"
        error={fieldError("quotaMb")}
        hint="1024 MB is 1 GB. Enter 0 for no limit."
      />
      <FormError error={create.error} known={["domainId", "localPart", "displayName", "quotaMb"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={create.busy}>
          Create shared mailbox
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={create.busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Every shared mailbox the administrator can see, with creation. */
export function SharedMailboxesPanel() {
  const router = useRouter();
  const toast = useToast();
  const { organizationId } = useScope();
  const controls = useListControls();
  const [domainFilter, setDomainFilter] = useState("");
  const [creating, setCreating] = useState(false);

  const options = useDomainOptions(organizationId);
  const domains = options.data?.items ?? [];
  const activeDomainId = domains.some((d) => d.id === domainFilter) ? domainFilter : "";
  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    domainId: activeDomainId || undefined,
    organizationId: organizationId || undefined,
  };
  const list = useQuery(`shared-mailboxes:${JSON.stringify(params)}`, () => api.sharedMailboxes.list(params));
  const noDomains = options.data !== undefined && options.data.total === 0;

  const columns: Column<SharedMailbox>[] = [
    {
      id: "address",
      header: "Shared mailbox",
      cell: (shared) => (
        <div className="min-w-0">
          <Link href={`/shared-mailboxes/${shared.id}`} className="block max-w-[62vw] truncate rounded font-semibold hover:text-brand-text sm:max-w-xs">
            {shared.address}
          </Link>
          {shared.displayName ? <p className="max-w-[62vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{shared.displayName}</p> : null}
          <p className="nums mt-0.5 text-[0.8125rem] text-muted md:hidden">{plural(shared.memberCount, "member")}</p>
        </div>
      ),
    },
    {
      id: "members",
      header: "Members",
      hideBelow: "md",
      cell: (shared) => <span className="nums">{formatCount(shared.memberCount)}</span>,
    },
    {
      id: "status",
      header: "Status",
      hideBelow: "md",
      cell: (shared) =>
        shared.canSend ? (
          <Badge tone="pass">Receiving and sending</Badge>
        ) : (
          <Badge tone="warn" icon={SendHorizontal}>
            Sending blocked
          </Badge>
        ),
    },
    {
      id: "open",
      header: "Manage",
      align: "right",
      cell: (shared) => (
        <LinkButton href={`/shared-mailboxes/${shared.id}`} variant="outline" size="sm">
          Manage<span className="sr-only"> {shared.address}</span>
        </LinkButton>
      ),
    },
  ];

  return (
    <>
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(shared) => shared.id}
        caption="Shared mailboxes"
        searchLabel="Search shared mailboxes"
        filtered={Boolean(activeDomainId)}
        filters={
          <>
            {domains.length > 1 ? (
              <FilterSelect
                label="Show shared mailboxes on"
                value={activeDomainId}
                onChange={(value) => {
                  setDomainFilter(value);
                  controls.setPage(1);
                }}
                options={[{ value: "", label: "All domains" }, ...domains.map((d) => ({ value: d.id, label: d.displayName }))]}
              />
            ) : null}
            <Button icon={Plus} className="ml-auto" onClick={() => setCreating(true)} disabled={noDomains}>
              New shared mailbox
            </Button>
          </>
        }
        empty={
          noDomains ? (
            <EmptyState
              icon={Mails}
              tone="mint"
              title="Add a domain first"
              action={
                <LinkButton href="/domains/new" icon={Plus}>
                  Add a domain
                </LinkButton>
              }
            >
              A shared mailbox is an address on one of your domains, so a domain has to exist before you can create one.
            </EmptyState>
          ) : (
            <EmptyState
              icon={Mails}
              tone="mint"
              title="No shared mailboxes yet"
              action={
                <Button icon={Plus} onClick={() => setCreating(true)}>
                  Create a shared mailbox
                </Button>
              }
            >
              A shared mailbox, such as support@ or billing@, is an inbox several people work from. Nobody signs in to it; each member
              opens it from their own mailbox, in webmail or any mail app.
            </EmptyState>
          )
        }
      />

      <Dialog open={creating} onClose={() => setCreating(false)} title="New shared mailbox">
        {creating ? (
          options.error ? (
            <FormError error={options.error} />
          ) : (
            <SharedMailboxCreateForm
              domains={domains}
              onCancel={() => setCreating(false)}
              onCreated={(shared) => {
                setCreating(false);
                toast(`${shared.address} was created. Now add the people who work from it.`);
                router.push(`/shared-mailboxes/${shared.id}`);
              }}
            />
          )
        ) : null}
      </Dialog>
    </>
  );
}

function SettingsCard({ shared, onChanged }: { shared: SharedMailboxDetail; onChanged: () => void }) {
  const toast = useToast();
  const [displayName, setDisplayName] = useState(shared.displayName);
  const [quota, setQuota] = useState(String(shared.quotaMb));
  const [errors, setErrors] = useState<Partial<Record<"displayName" | "quotaMb", string>>>({});
  const save = useAction(api.sharedMailboxes.update);
  const toggle = useAction(api.sharedMailboxes.update);

  const submit = async () => {
    const checked = collect({
      displayName: displayName.trim().length > 120 ? "Use 120 characters or fewer." : null,
      quotaMb: checkQuotaMb(quota),
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await save.run(shared.id, { displayName: displayName.trim(), quotaMb: Number(quota) });
    if (result.ok) {
      toast("Shared mailbox details saved.");
      onChanged();
    }
  };

  return (
    <Card>
      <CardHeader title="Details" />
      <div className="flex flex-col gap-5 p-5">
        <p className="text-sm">
          <span className="nums font-semibold">{shared.usedMb === null ? NOT_MEASURED : `${formatMb(shared.usedMb)} used`}</span>
          <span className="text-muted"> · {shared.quotaMb > 0 ? `limit ${formatMb(shared.quotaMb)}` : "no limit"}</span>
        </p>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <TextField label="Name" value={displayName} onChange={setDisplayName} autoComplete="off" error={errors.displayName ?? save.error?.fields.displayName} />
          <TextField
            label="Space"
            value={quota}
            onChange={setQuota}
            inputMode="numeric"
            suffix="MB"
            error={errors.quotaMb ?? save.error?.fields.quotaMb}
            hint="Enter 0 for no limit."
          />
          <FormError error={save.error} known={["displayName", "quotaMb"]} />
          <div>
            <Button type="submit" variant="outline" busy={save.busy}>
              Save details
            </Button>
          </div>
        </form>
        <div className="border-t border-line pt-5">
          <Switch
            label="Members can send from it"
            description="Turn off to stop everyone sending as or on behalf of this address. Mail sent to it still arrives."
            checked={shared.canSend}
            busy={toggle.busy}
            onChange={async (canSend) => {
              const result = await toggle.run(shared.id, { canSend });
              if (result.ok) {
                toast(canSend ? `Members can send from ${shared.address} again.` : `Sending from ${shared.address} is now blocked.`);
                onChanged();
              }
            }}
          />
          <div className="mt-3">
            <FormError error={toggle.error} />
          </div>
        </div>
      </div>
    </Card>
  );
}

function MemberRow({
  shared,
  member,
  onChanged,
  onRemove,
}: {
  shared: SharedMailboxDetail;
  member: SharedMailboxMember;
  onChanged: () => void;
  onRemove: (member: SharedMailboxMember) => void;
}) {
  const toast = useToast();
  const update = useAction(api.sharedMailboxes.updateMember);
  const [problem, setProblem] = useState<string | null>(null);

  const change = async (rights: Rights) => {
    if (!hasAnyRight(rights)) {
      setProblem("At least one right has to stay on. To take away all access, remove this member.");
      return;
    }
    setProblem(null);
    const result = await update.run(shared.id, member.mailboxId, rights);
    if (result.ok) {
      toast(`${member.address} can now: ${describeRights(result.value.rights).toLowerCase()}.`);
      onChanged();
    }
  };

  return (
    <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <p className="max-w-[78vw] truncate font-semibold sm:max-w-xs">{member.address}</p>
        {member.displayName ? <p className="max-w-[78vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{member.displayName}</p> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-2 sm:items-end">
        <div className="flex items-center gap-3">
          <RightsEditor value={member.rights} onChange={(rights) => void change(rights)} disabled={update.busy} compact legend={`Rights of ${member.address}`} />
          <IconButton icon={Trash2} tone="danger" label={`Remove ${member.address}`} onClick={() => onRemove(member)} />
        </div>
        {problem ? <p className="text-sm text-danger">{problem}</p> : null}
        <FormError error={update.error} />
      </div>
    </li>
  );
}

function AddMemberForm({ shared, onAdded }: { shared: SharedMailboxDetail; onAdded: () => void }) {
  const toast = useToast();
  const [address, setAddress] = useState("");
  const [rights, setRights] = useState<Rights>({ ...NO_RIGHTS, read: true, sendAs: true });
  const [errors, setErrors] = useState<Partial<Record<"address" | "rights", string>>>({});
  const add = useAction(api.sharedMailboxes.addMember);
  const domain = shared.address.slice(shared.address.indexOf("@") + 1);

  const submit = async () => {
    const checked = collect({
      address: checkEmail(address, "the address of the person's mailbox"),
      rights: hasAnyRight(rights) ? null : "Choose at least one thing they may do.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await add.run(shared.id, { address: address.trim().toLowerCase(), ...rights });
    if (result.ok) {
      toast(`${result.value.address} was added.`);
      setAddress("");
      onAdded();
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4 border-t border-line p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 className="text-sm font-semibold">Add a member</h3>
      <TextField
        label="Their mailbox"
        value={address}
        onChange={setAddress}
        placeholder={`hana@${domain}`}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.address ?? add.error?.fields.address}
        hint="Any mailbox in this organisation. They see the shared mailbox in webmail and in their mail apps within a minute."
      />
      <RightsEditor value={rights} onChange={setRights} />
      {errors.rights ? <p className="text-sm text-danger">{errors.rights}</p> : null}
      <FormError error={add.error} known={["address"]} />
      <div>
        <Button type="submit" icon={UserPlus} busy={add.busy}>
          Add member
        </Button>
      </div>
    </form>
  );
}

function MembersCard({ shared, onChanged }: { shared: SharedMailboxDetail; onChanged: () => void }) {
  const toast = useToast();
  const [removing, setRemoving] = useState<SharedMailboxMember | null>(null);
  return (
    <Card>
      <CardHeader
        title="Members"
        description="The people who work from this mailbox, and what each of them may do. Changes apply without anyone signing in again."
      />
      {shared.members.length === 0 ? (
        <p className="px-5 py-6 text-sm text-muted">Nobody can open this mailbox yet. Add the first member below.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Members">
          {shared.members.map((member) => (
            <MemberRow key={member.mailboxId} shared={shared} member={member} onChanged={onChanged} onRemove={setRemoving} />
          ))}
        </ul>
      )}
      <AddMemberForm shared={shared} onAdded={onChanged} />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Remove this member?"
        confirmLabel="Remove member"
        onConfirm={async () => {
          if (!removing) return;
          await api.sharedMailboxes.removeMember(shared.id, removing.mailboxId);
          toast(`${removing.address} was removed.`);
          onChanged();
        }}
      >
        <strong>{removing?.address}</strong> will no longer see <strong>{shared.address}</strong> or be able to send from it. Their
        own mailbox is not affected.
      </ConfirmDialog>
    </Card>
  );
}

/** One shared mailbox: its settings, its members and their rights, and deletion. */
export function SharedMailboxDetailView({
  shared,
  onChanged,
  onDeleted,
}: {
  shared: SharedMailboxDetail;
  onChanged: () => void;
  onDeleted: (result: DeletedSharedMailbox) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <div className="flex flex-col gap-6">
      <MembersCard shared={shared} onChanged={onChanged} />
      <SettingsCard key={`${shared.displayName}:${shared.quotaMb}`} shared={shared} onChanged={onChanged} />
      <Card>
        <CardHeader title="Delete" />
        <div className="flex flex-wrap items-center justify-between gap-4 p-5">
          <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
            Deleting removes the address and every member&apos;s access at once. The mail itself is kept on the server&apos;s disk; you
            are told where after deleting.
          </p>
          <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirmDelete(true)}>
            Delete shared mailbox
          </Button>
        </div>
      </Card>
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete this shared mailbox?"
        confirmLabel="Delete shared mailbox"
        typeToConfirm={shared.address}
        onConfirm={async () => {
          const deleted = await api.sharedMailboxes.remove(shared.id);
          onDeleted(deleted);
        }}
      >
        <strong>{shared.address}</strong> will stop receiving mail and its {plural(shared.members.length, "member")} will lose access.
        <p className="mt-2">
          Its mail is <strong>not</strong> erased: it stays on the server&apos;s disk until someone removes the folder there.
        </p>
      </ConfirmDialog>
    </div>
  );
}

/** Shown on the list after a deletion: where the mail still is. */
export function DeletedNotice({ deleted, onDismiss }: { deleted: DeletedSharedMailbox; onDismiss: () => void }) {
  return (
    <Notice tone="brand" icon={Info} title="Shared mailbox deleted. Its mail is still on the server." className="mb-4">
      {deleted.message}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <CopyButton value={`/var/vmail/${deleted.maildir}`} label="Copy the folder path" />
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </Notice>
  );
}

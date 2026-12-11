"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Plus, ShieldCheck, Trash2, UserPlus, UsersRound, X } from "lucide-react";
import { useId, useState } from "react";
import { api } from "@/lib/api";
import type { Domain, Group, GroupDetail, GroupMember, HeldMessage, SenderPolicy } from "@/lib/api/types";
import { formatBytes, formatCount, formatDateTime, plural } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { checkOptionalAddressList, checkSenderList, parseSenderList, SENDER_POLICY_INFO, senderPolicyLabel } from "@/lib/sharing";
import { checkEmail, checkLocalPart, collect, parseAddressList } from "@/lib/validate";
import { ConfirmDialog, Dialog } from "../dialog";
import { useDomainOptions } from "../mailboxes";
import { useScope } from "../shell";
import { EmptyState, ErrorState, LoadingState } from "../states";
import { FilterSelect, ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, FormError, IconButton, LinkButton, SelectField, Switch, TextAreaField, TextField, cx } from "../ui";

/** Radio buttons for who may send to a group, each with its explanation. */
function SenderPolicyField({ value, onChange, error }: { value: SenderPolicy; onChange: (policy: SenderPolicy) => void; error?: string }) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-sm font-semibold">Who may send to this group</legend>
      <div className="flex flex-col gap-2">
        {SENDER_POLICY_INFO.map((info) => (
          <label
            key={info.value}
            className={cx(
              "flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3",
              value === info.value ? "border-brand bg-brand-tint/40" : "border-line-strong hover:border-ink/40",
            )}
          >
            <input
              type="radio"
              name={name}
              value={info.value}
              checked={value === info.value}
              onChange={() => onChange(info.value)}
              className="mt-1 size-4 shrink-0 accent-[var(--brand)]"
            />
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{info.label}</span>
              <span className="prose-body block text-sm text-muted">{info.help}</span>
            </span>
          </label>
        ))}
      </div>
      {error ? (
        <p className="mt-1.5 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

type CreateField = "domainId" | "localPart" | "name" | "members";

function GroupCreateForm({ domains, onCreated, onCancel }: { domains: Domain[]; onCreated: (group: GroupDetail) => void; onCancel: () => void }) {
  const [domainId, setDomainId] = useState(domains.length === 1 ? domains[0].id : "");
  const [localPart, setLocalPart] = useState("");
  const [name, setName] = useState("");
  const [policy, setPolicy] = useState<SenderPolicy>("organization");
  const [members, setMembers] = useState("");
  const [errors, setErrors] = useState<Partial<Record<CreateField, string>>>({});
  const create = useAction(api.groups.create);
  const domain = domains.find((d) => d.id === domainId);

  const submit = async () => {
    const checked = collect<CreateField>({
      domainId: domain ? null : "Choose the domain for this group.",
      localPart: checkLocalPart(localPart),
      name: name.trim().length > 120 ? "Use 120 characters or fewer." : null,
      members: checkOptionalAddressList(members),
    });
    setErrors(checked.errors);
    if (!checked.ok || !domain) return;
    const result = await create.run({
      domainId: domain.id,
      localPart: localPart.trim().toLowerCase(),
      name: name.trim(),
      // "Only the people you list" needs the list, which is set on the next screen.
      senderPolicy: policy === "list" ? "members" : policy,
      members: parseAddressList(members),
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
          onChange={setDomainId}
          placeholder="Choose a domain"
          options={domains.map((d) => ({ value: d.id, label: d.displayName }))}
          error={fieldError("domainId")}
        />
      ) : null}
      <TextField
        label="Group address"
        value={localPart}
        onChange={setLocalPart}
        placeholder="team"
        suffix={domain ? `@${domain.name}` : "@ choose a domain"}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={fieldError("localPart")}
        hint="Mail sent to this address goes to every member. It has no inbox or password of its own."
      />
      <TextField label="Name" value={name} onChange={setName} placeholder="Sales team" autoComplete="off" optional error={fieldError("name")} />
      <TextAreaField
        label="Members"
        value={members}
        onChange={setMembers}
        placeholder={`hana@${domain?.name ?? "example.org"}\nsales@${domain?.name ?? "example.org"}`}
        error={fieldError("members")}
        hint="Mailboxes or other groups in this organisation, one address per line or separated by commas. You can add more later."
      />
      <SelectField
        label="Who may send to it"
        value={policy === "list" ? "members" : policy}
        onChange={(value) => setPolicy(value as SenderPolicy)}
        options={SENDER_POLICY_INFO.filter((info) => info.value !== "list").map((info) => ({ value: info.value, label: info.label }))}
        hint="You can limit it to a list of people, and turn on moderation, after creating the group."
      />
      <FormError error={create.error} known={["domainId", "localPart", "name", "members"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={create.busy}>
          Create group
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={create.busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Every group the administrator can see, with creation. */
export function GroupsPanel() {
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
  const list = useQuery(`groups:${JSON.stringify(params)}`, () => api.groups.list(params));
  const noDomains = options.data !== undefined && options.data.total === 0;

  const columns: Column<Group>[] = [
    {
      id: "address",
      header: "Group",
      cell: (group) => (
        <div className="min-w-0">
          <Link href={`/groups/${group.id}`} className="block max-w-[62vw] truncate rounded font-semibold hover:text-brand-text sm:max-w-xs">
            {group.address}
          </Link>
          {group.name ? <p className="max-w-[62vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{group.name}</p> : null}
          <p className="nums mt-0.5 text-[0.8125rem] text-muted md:hidden">
            {plural(group.memberCount, "member")} · {senderPolicyLabel(group.senderPolicy)}
          </p>
        </div>
      ),
    },
    { id: "members", header: "Members", hideBelow: "md", cell: (group) => <span className="nums">{formatCount(group.memberCount)}</span> },
    {
      id: "policy",
      header: "Who may send",
      hideBelow: "md",
      cell: (group) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <span>{senderPolicyLabel(group.senderPolicy)}</span>
          {group.moderated ? (
            <Badge tone="violet" icon={ShieldCheck}>
              Moderated
            </Badge>
          ) : null}
        </span>
      ),
    },
    {
      id: "open",
      header: "Manage",
      align: "right",
      cell: (group) => (
        <LinkButton href={`/groups/${group.id}`} variant="outline" size="sm">
          Manage<span className="sr-only"> {group.address}</span>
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
        rowKey={(group) => group.id}
        caption="Groups"
        searchLabel="Search groups"
        filtered={Boolean(activeDomainId)}
        filters={
          <>
            {domains.length > 1 ? (
              <FilterSelect
                label="Show groups on"
                value={activeDomainId}
                onChange={(value) => {
                  setDomainFilter(value);
                  controls.setPage(1);
                }}
                options={[{ value: "", label: "All domains" }, ...domains.map((d) => ({ value: d.id, label: d.displayName }))]}
              />
            ) : null}
            <Button icon={Plus} className="ml-auto" onClick={() => setCreating(true)} disabled={noDomains}>
              New group
            </Button>
          </>
        }
        empty={
          noDomains ? (
            <EmptyState
              icon={UsersRound}
              tone="sun"
              title="Add a domain first"
              action={
                <LinkButton href="/domains/new" icon={Plus}>
                  Add a domain
                </LinkButton>
              }
            >
              A group is an address on one of your domains, so a domain has to exist before you can create one.
            </EmptyState>
          ) : (
            <EmptyState
              icon={UsersRound}
              tone="sun"
              title="No groups yet"
              action={
                <Button icon={Plus} onClick={() => setCreating(true)}>
                  Create a group
                </Button>
              }
            >
              A group, such as team@ or sales@, passes each message on to all of its members. You choose who may send to it, and can
              have a moderator approve messages first.
            </EmptyState>
          )
        }
      />
      <Dialog open={creating} onClose={() => setCreating(false)} title="New group">
        {creating ? (
          options.error ? (
            <FormError error={options.error} />
          ) : (
            <GroupCreateForm
              domains={domains}
              onCancel={() => setCreating(false)}
              onCreated={(group) => {
                setCreating(false);
                toast(`${group.address} was created.`);
                router.push(`/groups/${group.id}`);
              }}
            />
          )
        ) : null}
      </Dialog>
    </>
  );
}

function MembersCard({ group, onSaved }: { group: GroupDetail; onSaved: (group: GroupDetail) => void }) {
  const toast = useToast();
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [removing, setRemoving] = useState<GroupMember | null>(null);
  const save = useAction(api.groups.update);
  const domain = group.address.slice(group.address.indexOf("@") + 1);
  const current = group.members.map((m) => m.address);

  const addMember = async () => {
    const problem = checkEmail(address, "the address of a mailbox or group");
    const value = address.trim().toLowerCase();
    const duplicate = !problem && current.includes(value) ? `${value} is already a member.` : null;
    setError(problem ?? duplicate ?? undefined);
    if (problem || duplicate) return;
    const result = await save.run(group.id, { members: [...current, value] });
    if (result.ok) {
      toast(`${value} was added to ${group.address}.`);
      setAddress("");
      onSaved(result.value);
    }
  };

  return (
    <Card>
      <CardHeader title="Members" description="Every message sent to the group is delivered to each of these mailboxes and groups." />
      {group.members.length === 0 ? (
        <p className="px-5 py-6 text-sm text-muted">This group has no members yet. Mail sent to it is refused until you add one.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Members">
          {group.members.map((member) => (
            <li key={`${member.kind}:${member.id}`} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="flex max-w-[70vw] items-center gap-2 font-semibold sm:max-w-md">
                  <span className="truncate">{member.address}</span>
                  {member.kind === "group" ? <Badge tone="sun">Group</Badge> : null}
                </p>
                {member.name ? <p className="max-w-[70vw] truncate text-[0.8125rem] text-muted sm:max-w-md">{member.name}</p> : null}
              </div>
              <IconButton icon={Trash2} tone="danger" label={`Remove ${member.address}`} onClick={() => setRemoving(member)} />
            </li>
          ))}
        </ul>
      )}
      <form
        noValidate
        className="flex flex-col gap-4 border-t border-line p-5 sm:flex-row sm:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          void addMember();
        }}
      >
        <div className="min-w-0 flex-1">
          <TextField
            label="Add a member"
            value={address}
            onChange={setAddress}
            placeholder={`hana@${domain}`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            error={error ?? save.error?.fields.members}
            hint="A mailbox or another group in this organisation."
          />
        </div>
        <Button type="submit" variant="outline" icon={UserPlus} busy={save.busy} className="sm:mt-7">
          Add
        </Button>
      </form>
      {save.error ? (
        <div className="px-5 pb-5">
          <FormError error={save.error} known={["members"]} />
        </div>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Remove this member?"
        confirmLabel="Remove member"
        onConfirm={async () => {
          if (!removing) return;
          const updated = await api.groups.update(group.id, { members: current.filter((a) => a !== removing.address) });
          toast(`${removing.address} was removed from ${group.address}.`);
          onSaved(updated);
        }}
      >
        <strong>{removing?.address}</strong> will stop receiving mail sent to <strong>{group.address}</strong>.
      </ConfirmDialog>
    </Card>
  );
}

type PolicyField = "allowedSenders" | "moderators";

function SendingCard({ group, onSaved }: { group: GroupDetail; onSaved: (group: GroupDetail) => void }) {
  const toast = useToast();
  const [policy, setPolicy] = useState<SenderPolicy>(group.senderPolicy);
  const [senders, setSenders] = useState(group.allowedSenders.join("\n"));
  const [moderated, setModerated] = useState(group.moderated);
  const [moderators, setModerators] = useState(group.moderators.map((m) => m.address).join("\n"));
  const [errors, setErrors] = useState<Partial<Record<PolicyField, string>>>({});
  const save = useAction(api.groups.update);
  const domain = group.address.slice(group.address.indexOf("@") + 1);

  const submit = async () => {
    const moderatorList = parseAddressList(moderators);
    const checked = collect<PolicyField>({
      allowedSenders: policy === "list" ? checkSenderList(senders, true) : null,
      moderators: checkOptionalAddressList(moderators) ?? (moderated && moderatorList.length === 0 ? "Add at least one moderator, or turn moderation off." : null),
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await save.run(group.id, {
      senderPolicy: policy,
      allowedSenders: policy === "list" ? parseSenderList(senders) : group.allowedSenders,
      moderated,
      moderators: moderatorList,
    });
    if (result.ok) {
      toast(`Sending rules for ${group.address} saved.`);
      onSaved(result.value);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Who may send"
        description="Checked by the mail server while the message is being sent, so a refused sender is told straight away."
      />
      <form
        noValidate
        className="flex flex-col gap-5 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <SenderPolicyField value={policy} onChange={setPolicy} error={save.error?.fields.senderPolicy} />
        {policy === "list" ? (
          <TextAreaField
            label="Allowed senders"
            value={senders}
            onChange={setSenders}
            rows={4}
            placeholder={`boss@${domain}\n@partner.example`}
            error={errors.allowedSenders ?? save.error?.fields.allowedSenders}
            hint="Full addresses, or @ and a domain to allow everyone at that domain. One per line or separated by commas."
          />
        ) : null}
        <div className="flex flex-col gap-4 border-t border-line pt-5">
          <Switch
            label="Moderate messages"
            description="Messages from anyone but a moderator wait until a moderator releases them. Moderators can do that here or in webmail."
            checked={moderated}
            onChange={setModerated}
          />
          <TextAreaField
            label="Moderators"
            value={moderators}
            onChange={setModerators}
            rows={3}
            placeholder={`hana@${domain}`}
            error={errors.moderators ?? save.error?.fields.moderators}
            hint="Mailboxes in this organisation. Moderators may always send to the group, and their messages are never held."
          />
        </div>
        <FormError error={save.error} known={["senderPolicy", "allowedSenders", "moderators"]} />
        <div>
          <Button type="submit" variant="outline" busy={save.busy}>
            Save sending rules
          </Button>
        </div>
      </form>
    </Card>
  );
}

function NameCard({ group, onSaved }: { group: GroupDetail; onSaved: (group: GroupDetail) => void }) {
  const toast = useToast();
  const [name, setName] = useState(group.name);
  const [error, setError] = useState<string | undefined>();
  const save = useAction(api.groups.update);
  return (
    <Card>
      <CardHeader title="Name" description="Helps people tell groups apart in lists." />
      <form
        noValidate
        className="flex flex-col gap-4 p-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const problem = name.trim().length > 120 ? "Use 120 characters or fewer." : null;
          setError(problem ?? undefined);
          if (problem) return;
          const result = await save.run(group.id, { name: name.trim() });
          if (result.ok) {
            toast("Group name saved.");
            onSaved(result.value);
          }
        }}
      >
        <TextField label="Name" value={name} onChange={setName} autoComplete="off" error={error ?? save.error?.fields.name} />
        <FormError error={save.error} known={["name"]} />
        <div>
          <Button type="submit" variant="outline" busy={save.busy} disabled={name.trim() === group.name}>
            Save name
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Messages waiting for a moderator, with release and decline. */
function HeldCard({ group }: { group: GroupDetail }) {
  const toast = useToast();
  const held = useQuery(`group-held:${group.id}`, () => api.groups.held(group.id));
  const [releasing, setReleasing] = useState<HeldMessage | null>(null);
  const [declining, setDeclining] = useState<HeldMessage | null>(null);

  let body: React.ReactNode;
  if (held.error) body = <ErrorState error={held.error} onRetry={held.reload} compact />;
  else if (!held.data) body = <LoadingState label="Loading held messages" compact />;
  else if (held.data.items.length === 0) body = <p className="px-5 py-6 text-sm text-muted">No messages are waiting.</p>;
  else
    body = (
      <ul className="divide-y divide-line" aria-label="Held messages">
        {held.data.items.map((message) => (
          <li key={message.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="max-w-[78vw] truncate font-semibold sm:max-w-md">{message.subject || "(no subject)"}</p>
              <p className="max-w-[78vw] truncate text-[0.8125rem] text-muted sm:max-w-md">
                From {message.from || message.sender || "an empty sender (a bounce)"}
              </p>
              <p className="nums text-xs text-muted">
                {formatDateTime(message.arrivedAt)} · {formatBytes(message.size)}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" icon={Check} onClick={() => setReleasing(message)}>
                Release
              </Button>
              <Button size="sm" variant="danger-outline" icon={X} onClick={() => setDeclining(message)}>
                Decline
              </Button>
            </div>
          </li>
        ))}
      </ul>
    );

  return (
    <Card>
      <CardHeader
        title="Waiting for a moderator"
        description="Released messages are delivered to every member. Release them within a few days: the mail server gives up on messages it has held too long."
        actions={
          <Button variant="ghost" size="sm" onClick={held.reload} disabled={held.loading}>
            Refresh
          </Button>
        }
      />
      {body}
      <ConfirmDialog
        open={releasing !== null}
        onClose={() => setReleasing(null)}
        title="Release this message?"
        confirmLabel="Release message"
        danger={false}
        onConfirm={async () => {
          if (!releasing) return;
          await api.groups.release(group.id, releasing.id);
          toast("The message was released and is being delivered.");
          held.reload();
        }}
      >
        <strong>{releasing?.subject || "(no subject)"}</strong> from {releasing?.from || releasing?.sender} will be delivered to everyone in{" "}
        <strong>{group.address}</strong>.
      </ConfirmDialog>
      <ConfirmDialog
        open={declining !== null}
        onClose={() => setDeclining(null)}
        title="Decline this message?"
        confirmLabel="Decline and delete"
        onConfirm={async () => {
          if (!declining) return;
          await api.groups.decline(group.id, declining.id);
          toast("The message was declined and deleted.");
          held.reload();
        }}
      >
        <strong>{declining?.subject || "(no subject)"}</strong> will be deleted without being delivered. The sender is not told.
      </ConfirmDialog>
    </Card>
  );
}

/** One group: members, who may send, moderation, held messages, name and deletion. */
export function GroupDetailView({ group, onSaved, onDeleted }: { group: GroupDetail; onSaved: (group: GroupDetail) => void; onDeleted: () => void }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const sendingKey = `${group.senderPolicy}:${group.moderated}:${group.allowedSenders.join(",")}:${group.moderators.map((m) => m.mailboxId).join(",")}`;
  return (
    <div className="flex flex-col gap-6">
      {group.moderated ? <HeldCard group={group} /> : null}
      <MembersCard group={group} onSaved={onSaved} />
      <SendingCard key={sendingKey} group={group} onSaved={onSaved} />
      <NameCard key={group.name} group={group} onSaved={onSaved} />
      <Card>
        <CardHeader title="Delete" />
        <div className="flex flex-wrap items-center justify-between gap-4 p-5">
          <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
            Deleting the group refuses mail sent to its address from then on. Its members&apos; own mailboxes are not affected.
          </p>
          <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirmDelete(true)}>
            Delete group
          </Button>
        </div>
      </Card>
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete this group?"
        confirmLabel="Delete group"
        typeToConfirm={group.address}
        onConfirm={async () => {
          await api.groups.remove(group.id);
          onDeleted();
        }}
      >
        Mail sent to <strong>{group.address}</strong> will be refused from now on, and it is taken out of any group it belongs to.
      </ConfirmDialog>
    </div>
  );
}


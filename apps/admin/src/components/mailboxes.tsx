"use client";

import Link from "next/link";
import { CircleCheck, Inbox, Info, LogIn, Plus, SendHorizontal, Settings2, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { DeletedMailbox, Domain, Mailbox } from "@/lib/api/types";
import { NOT_MEASURED, formatMb, measuredLabel, quotaLevel, quotaPercent } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { checkLocalPart, checkPassword, checkQuotaMb, collect } from "@/lib/validate";
import { ConfirmDialog, Dialog } from "./dialog";
import { MailboxAppPasswords } from "./identity/app-passwords";
import { useScope } from "./shell";
import { DelegatesPanel } from "./sharing/delegates";
import { EmptyState } from "./states";
import { FilterSelect, ListCard, type Column } from "./table";
import { useToast } from "./toast";
import {
  Badge,
  Button,
  CopyButton,
  CopyValue,
  FormError,
  LinkButton,
  Meter,
  Notice,
  PasswordField,
  SelectField,
  Switch,
  TextField,
} from "./ui";

/** Domains to offer in a "which domain?" dropdown. The API returns at most 100 here. */
export function useDomainOptions(organizationId: string) {
  return useQuery(`domain-options:${organizationId}`, () =>
    api.domains.list({ pageSize: 100, organizationId: organizationId || undefined }),
  );
}

type CreateField = "domainId" | "localPart" | "displayName" | "password" | "quotaMb";

/**
 * Creates a mailbox, then shows the address and password once so they can be
 * passed on. Used in the mailbox list and in the first-run setup.
 */
export function MailboxCreateForm({
  domains,
  fixedDomain,
  onCreated,
  onDone,
  doneLabel = "Done",
  onCancel,
}: {
  domains: Domain[];
  fixedDomain?: Domain;
  /** Called as soon as the mailbox exists. */
  onCreated?: (mailbox: Mailbox) => void;
  /** Called when the person has seen the sign-in details and moves on. */
  onDone: (mailbox: Mailbox) => void;
  doneLabel?: string;
  onCancel?: () => void;
}) {
  const initialDomain = fixedDomain ?? (domains.length === 1 ? domains[0] : undefined);
  const [domainId, setDomainId] = useState(initialDomain?.id ?? "");
  const [localPart, setLocalPart] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [quota, setQuota] = useState(String(initialDomain?.defaultQuotaMb ?? 1024));
  const [quotaTouched, setQuotaTouched] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<CreateField, string>>>({});
  const [created, setCreated] = useState<Mailbox | null>(null);
  const create = useAction(api.mailboxes.create);

  const domain = fixedDomain ?? domains.find((d) => d.id === domainId);

  const chooseDomain = (id: string) => {
    setDomainId(id);
    const next = domains.find((d) => d.id === id);
    // Follow the domain's default size unless the person already chose one.
    if (next && !quotaTouched) setQuota(String(next.defaultQuotaMb));
  };

  const submit = async () => {
    const checked = collect<CreateField>({
      domainId: domain ? null : "Choose the domain for this mailbox.",
      localPart: checkLocalPart(localPart),
      // The API accepts a mailbox without a name; only its length is limited.
      displayName: displayName.trim().length > 120 ? "Use 120 characters or fewer." : null,
      password: checkPassword(password, "mailbox"),
      quotaMb: checkQuotaMb(quota),
    });
    setErrors(checked.errors);
    if (!checked.ok || !domain) return;
    const result = await create.run({
      domainId: domain.id,
      localPart: localPart.trim().toLowerCase(),
      displayName: displayName.trim(),
      password,
      quotaMb: Number(quota),
    });
    if (result.ok) {
      setCreated(result.value);
      onCreated?.(result.value);
    }
  };

  const fieldError = (field: CreateField) => errors[field] ?? create.error?.fields[field];

  if (created) {
    return (
      <div className="flex flex-col gap-5">
        <Notice tone="pass" icon={CircleCheck} title="Mailbox created">
          Pass these details to the person who will use it. The password is not shown again after you leave this step.
        </Notice>
        <CopyValue label="Email address" value={created.address} />
        <CopyValue label="Password" value={password} />
        <div>
          <Button onClick={() => onDone(created)}>{doneLabel}</Button>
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
      {!fixedDomain && domains.length > 1 ? (
        <SelectField
          label="Domain"
          value={domainId}
          onChange={chooseDomain}
          placeholder="Choose a domain"
          options={domains.map((d) => ({ value: d.id, label: d.displayName }))}
          error={fieldError("domainId")}
        />
      ) : null}
      <TextField
        label="Email address"
        value={localPart}
        onChange={setLocalPart}
        placeholder="hana"
        suffix={domain ? `@${domain.name}` : "@ choose a domain"}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={fieldError("localPart")}
      />
      <TextField
        label="Name"
        value={displayName}
        onChange={setDisplayName}
        placeholder="Hana Sato"
        autoComplete="off"
        optional
        error={fieldError("displayName")}
        hint="The person or team who uses this mailbox."
      />
      <PasswordField
        label="Password"
        value={password}
        onChange={setPassword}
        canGenerate
        error={fieldError("password")}
        hint="At least 10 characters. “Suggest” makes a strong one for you."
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
      <FormError error={create.error} known={["domainId", "localPart", "displayName", "password", "quotaMb"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={create.busy}>
          Create mailbox
        </Button>
        {onCancel ? (
          <Button variant="ghost" onClick={onCancel} disabled={create.busy}>
            Cancel
          </Button>
        ) : null}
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

/** Everything that can be done to one mailbox, in one place. */
function MailboxManager({
  mailbox,
  onChanged,
  onDeleted,
}: {
  mailbox: Mailbox;
  onChanged: (mailbox: Mailbox) => void;
  onDeleted: (result: DeletedMailbox) => void;
}) {
  const toast = useToast();
  const [displayName, setDisplayName] = useState(mailbox.displayName);
  const [quota, setQuota] = useState(String(mailbox.quotaMb));
  const [detailErrors, setDetailErrors] = useState<Partial<Record<"displayName" | "quotaMb", string>>>({});
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [passwordSet, setPasswordSet] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = useAction(api.mailboxes.update);
  const toggleLogin = useAction(api.mailboxes.update);
  const toggleSend = useAction(api.mailboxes.update);
  const reset = useAction(api.mailboxes.setPassword);

  const saveDetails = async () => {
    const checked = collect({
      displayName: displayName.trim().length > 120 ? "Use 120 characters or fewer." : null,
      quotaMb: checkQuotaMb(quota),
    });
    setDetailErrors(checked.errors);
    if (!checked.ok) return;
    const result = await save.run(mailbox.id, { displayName: displayName.trim(), quotaMb: Number(quota) });
    if (result.ok) {
      onChanged(result.value);
      toast("Mailbox details saved.");
    }
  };

  const setLogin = async (canLogin: boolean) => {
    const result = await toggleLogin.run(mailbox.id, { canLogin });
    if (result.ok) {
      onChanged(result.value);
      toast(canLogin ? `${mailbox.address} can sign in again.` : `Sign-in is now blocked for ${mailbox.address}.`);
    }
  };

  const setSend = async (canSend: boolean) => {
    const result = await toggleSend.run(mailbox.id, { canSend });
    if (result.ok) {
      onChanged(result.value);
      toast(canSend ? `${mailbox.address} can send mail again.` : `Sending is now blocked for ${mailbox.address}.`);
    }
  };

  const resetPassword = async () => {
    const problem = checkPassword(password, "mailbox");
    setPasswordError(problem ?? undefined);
    setPasswordSet(false);
    if (problem) return;
    const result = await reset.run(mailbox.id, password);
    if (result.ok) setPasswordSet(true);
  };

  const percent = quotaPercent(mailbox.usedMb, mailbox.quotaMb);
  const level = quotaLevel(percent);
  const measured = measuredLabel(mailbox.usageUpdatedAt);

  return (
    <div className="flex flex-col gap-5">
      <Section title="Storage">
        <div>
          <div className="mb-2 flex items-baseline justify-between gap-3 text-sm">
            <span className="nums font-semibold">
              {mailbox.usedMb === null ? NOT_MEASURED : `${formatMb(mailbox.usedMb)} used`}
            </span>
            <span className="nums text-muted">
              {mailbox.quotaMb > 0
                ? percent === null
                  ? `Limit ${formatMb(mailbox.quotaMb)}`
                  : `${percent}% of ${formatMb(mailbox.quotaMb)}`
                : "No limit"}
            </span>
          </div>
          {percent !== null ? (
            <Meter percent={percent} tone={level === "full" ? "danger" : level === "high" ? "warn" : "brand"} label="Space used" />
          ) : null}
          {mailbox.usedMb === null ? (
            <p className="mt-2 text-sm text-muted">
              {mailbox.usageUpdatedAt
                ? `The server's last count (${measured}) does not include this mailbox or is too old to show. The figure appears after the next count.`
                : "The server has not counted mailbox sizes yet. The figure appears after its first count, a few minutes after the mail services start."}
            </p>
          ) : measured ? (
            <p className="mt-2 text-xs text-muted">Last {measured}.</p>
          ) : null}
          {level === "full" ? (
            <p className="mt-2 text-sm text-danger">This mailbox is full or nearly full. New mail may be refused until space is freed or added.</p>
          ) : null}
        </div>
      </Section>

      <Section title="Details">
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveDetails();
          }}
        >
          <TextField
            label="Name"
            value={displayName}
            onChange={setDisplayName}
            autoComplete="off"
            error={detailErrors.displayName ?? save.error?.fields.displayName}
          />
          <TextField
            label="Space"
            value={quota}
            onChange={setQuota}
            inputMode="numeric"
            suffix="MB"
            error={detailErrors.quotaMb ?? save.error?.fields.quotaMb}
            hint="Enter 0 for no limit."
          />
          <FormError error={save.error} known={["displayName", "quotaMb"]} />
          <div>
            <Button type="submit" variant="outline" busy={save.busy}>
              Save details
            </Button>
          </div>
        </form>
      </Section>

      <Section title="Access">
        <Switch
          label="Can sign in"
          description="Turn off to block webmail, mail apps and sending. Mail sent to this address is still delivered and kept. Sign-in is also blocked while the domain or organisation is suspended."
          checked={mailbox.canLogin}
          busy={toggleLogin.busy}
          onChange={(value) => void setLogin(value)}
        />
        <Switch
          label="Can send mail"
          description="Turn off to stop this mailbox sending, for example if its password was stolen. Receiving still works. Sending is also blocked until the domain is verified."
          checked={mailbox.canSend}
          busy={toggleSend.busy}
          onChange={(value) => void setSend(value)}
        />
        <FormError error={toggleLogin.error ?? toggleSend.error} />
      </Section>

      <Section title="Password">
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void resetPassword();
          }}
        >
          <PasswordField
            label="New password"
            value={password}
            onChange={(value) => {
              setPassword(value);
              setPasswordSet(false);
            }}
            canGenerate
            error={passwordError ?? reset.error?.fields.password}
            hint="The old password stops working straight away. Mail apps will ask for the new one."
          />
          <FormError error={reset.error} known={["password"]} />
          {passwordSet ? (
            <Notice tone="pass" icon={CircleCheck} title="Password changed">
              Copy it now and pass it on safely. It is not shown again.
              <div className="mt-3">
                <CopyValue label="New password" value={password} />
              </div>
            </Notice>
          ) : null}
          <div>
            <Button type="submit" variant="outline" busy={reset.busy}>
              Set new password
            </Button>
          </div>
        </form>
      </Section>

      {/* sharing */}
      <Section title="Delegates">
        <DelegatesPanel mailbox={mailbox} />
      </Section>

      {/* identity */}
      <Section title="App passwords">
        <MailboxAppPasswords mailbox={mailbox} />
      </Section>

      <Section title="Delete">
        <p className="prose-body text-sm text-muted">
          Deleting removes the address and its sign-in at once and cannot be undone. The mail itself is kept on the server&apos;s disk;
          you are told where after deleting.
        </p>
        <div>
          <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirmDelete(true)}>
            Delete mailbox
          </Button>
        </div>
      </Section>

      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete this mailbox?"
        confirmLabel="Delete mailbox"
        typeToConfirm={mailbox.address}
        onConfirm={async () => {
          const deleted = await api.mailboxes.remove(mailbox.id);
          onDeleted(deleted);
        }}
      >
        <strong>{mailbox.address}</strong> will stop receiving mail and nobody will be able to sign in to it. It is taken out of every
        alias that delivers to it, and an alias left with nowhere to deliver is deleted too.
        <p className="mt-2">
          Its mail is <strong>not</strong> erased: it stays on the server&apos;s disk until someone removes the folder there. A new
          mailbox created later with the same address would see that mail.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function MailboxStatus({ mailbox }: { mailbox: Mailbox }) {
  if (mailbox.canLogin && mailbox.canSend) {
    return (
      <Badge tone="pass" icon={CircleCheck}>
        Active
      </Badge>
    );
  }
  return (
    <span className="flex flex-wrap gap-1.5">
      {!mailbox.canLogin ? (
        <Badge tone="danger" icon={LogIn}>
          Sign-in blocked
        </Badge>
      ) : null}
      {!mailbox.canSend ? (
        <Badge tone="warn" icon={SendHorizontal}>
          Sending blocked
        </Badge>
      ) : null}
    </span>
  );
}

function Usage({ mailbox }: { mailbox: Mailbox }) {
  const percent = quotaPercent(mailbox.usedMb, mailbox.quotaMb);
  const level = quotaLevel(percent);
  const limit = mailbox.quotaMb > 0 ? formatMb(mailbox.quotaMb) : "no limit";
  if (mailbox.usedMb === null) {
    return (
      <div className="w-36">
        <p className="text-[0.8125rem] text-muted">{NOT_MEASURED}</p>
        <p className="nums text-xs text-muted">Limit: {limit}</p>
      </div>
    );
  }
  return (
    <div className="w-36" title={measuredLabel(mailbox.usageUpdatedAt) || undefined}>
      <p className="nums mb-1.5 text-[0.8125rem]">
        {formatMb(mailbox.usedMb)} <span className="text-muted">of {limit}</span>
      </p>
      {percent !== null ? (
        <Meter
          percent={percent}
          tone={level === "full" ? "danger" : level === "high" ? "warn" : "brand"}
          label={`${mailbox.address} has used ${percent}% of its space`}
        />
      ) : null}
    </div>
  );
}

/**
 * The mailbox list with search, creation and management. With `domain` set
 * it is limited to that domain (used on the domain page).
 */
export function MailboxesPanel({ domain }: { domain?: Domain }) {
  const { organizationId } = useScope();
  const controls = useListControls();
  const [domainFilter, setDomainFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [managingId, setManagingId] = useState<string | null>(null);
  const [managed, setManaged] = useState<Mailbox | null>(null);
  // Kept on screen until dismissed: it says where the deleted mailbox's mail still is.
  const [deleted, setDeleted] = useState<DeletedMailbox | null>(null);

  const options = useDomainOptions(domain ? "" : organizationId);
  const domains = domain ? [domain] : (options.data?.items ?? []);
  // A filter left over from another organisation is ignored.
  const activeDomainId = domain?.id ?? (domains.some((d) => d.id === domainFilter) ? domainFilter : "");

  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    domainId: activeDomainId || undefined,
    organizationId: domain ? undefined : organizationId || undefined,
  };
  const list = useQuery(`mailboxes:${JSON.stringify(params)}`, () => api.mailboxes.list(params));

  const current = managed && managed.id === managingId ? managed : (list.data?.items.find((m) => m.id === managingId) ?? null);
  const noDomains = !domain && options.data !== undefined && options.data.total === 0;

  const columns: Column<Mailbox>[] = [
    {
      id: "address",
      header: "Mailbox",
      cell: (mailbox) => (
        <div className="min-w-0">
          <button
            type="button"
            onClick={() => {
              setManaged(null);
              setManagingId(mailbox.id);
            }}
            className="block max-w-[62vw] truncate rounded text-left font-semibold hover:text-brand-text sm:max-w-xs"
          >
            {mailbox.address}
          </button>
          {mailbox.displayName ? (
            <p className="max-w-[62vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{mailbox.displayName}</p>
          ) : null}
          <div className="mt-2 flex flex-col gap-2 md:hidden">
            <Usage mailbox={mailbox} />
            {mailbox.canLogin && mailbox.canSend ? null : <MailboxStatus mailbox={mailbox} />}
          </div>
        </div>
      ),
    },
    { id: "usage", header: "Space used", hideBelow: "md", cell: (mailbox) => <Usage mailbox={mailbox} /> },
    { id: "status", header: "Status", hideBelow: "md", cell: (mailbox) => <MailboxStatus mailbox={mailbox} /> },
    {
      id: "actions",
      header: "Manage",
      align: "right",
      cell: (mailbox) => (
        <Button
          variant="outline"
          size="sm"
          icon={Settings2}
          aria-label={`Manage ${mailbox.address}`}
          onClick={() => {
            setManaged(null);
            setManagingId(mailbox.id);
          }}
        >
          <span className="max-sm:sr-only">Manage</span>
        </Button>
      ),
    },
  ];

  return (
    <>
      {deleted ? (
        <Notice tone="brand" icon={Info} title="Mailbox deleted. Its mail is still on the server." className="mb-4">
          {deleted.message}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <CopyButton value={`/var/vmail/${deleted.maildir}`} label="Copy the folder path" />
            <Button variant="ghost" size="sm" onClick={() => setDeleted(null)}>
              Dismiss
            </Button>
          </div>
        </Notice>
      ) : null}
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(mailbox) => mailbox.id}
        caption={domain ? `Mailboxes on ${domain.name}` : "Mailboxes"}
        searchLabel="Search mailboxes"
        filtered={Boolean(activeDomainId) && !domain}
        filters={
          <>
            {!domain && domains.length > 1 ? (
              <FilterSelect
                label="Show mailboxes on"
                value={activeDomainId}
                onChange={(value) => {
                  setDomainFilter(value);
                  controls.setPage(1);
                }}
                options={[{ value: "", label: "All domains" }, ...domains.map((d) => ({ value: d.id, label: d.displayName }))]}
              />
            ) : null}
            <Button icon={Plus} className="ml-auto" onClick={() => setCreating(true)} disabled={noDomains}>
              New mailbox
            </Button>
          </>
        }
        empty={
          noDomains ? (
            <EmptyState
              icon={Inbox}
              tone="violet"
              title="Add a domain first"
              action={
                <LinkButton href="/domains/new" icon={Plus}>
                  Add a domain
                </LinkButton>
              }
            >
              A mailbox is an address on one of your domains, so a domain has to exist before you can create one.
            </EmptyState>
          ) : (
            <EmptyState
              icon={Inbox}
              tone="violet"
              title="No mailboxes yet"
              action={
                <Button icon={Plus} onClick={() => setCreating(true)}>
                  Create a mailbox
                </Button>
              }
            >
              A mailbox is an email address with its own password and storage, such as hana@{domain?.name ?? "example.org"}.
            </EmptyState>
          )
        }
      />

      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="New mailbox"
        description={domain ? `An address on ${domain.name}.` : undefined}
      >
        {creating ? (
          options.error && !domain ? (
            <FormError error={options.error} />
          ) : (
            <MailboxCreateForm
              domains={domains}
              fixedDomain={domain}
              onCreated={() => list.reload()}
              onDone={() => setCreating(false)}
              onCancel={() => setCreating(false)}
            />
          )
        ) : null}
        {creating && !domain && options.data && options.data.total > options.data.items.length ? (
          <p className="prose-body mt-4 text-sm text-muted">
            Only the first {options.data.items.length} domains are listed here. For any other, open it from{" "}
            <Link href="/domains" className="font-semibold text-brand-text hover:underline">
              Domains
            </Link>{" "}
            and create the mailbox there.
          </p>
        ) : null}
      </Dialog>

      <Dialog open={current !== null} onClose={() => setManagingId(null)} title={current?.address ?? "Mailbox"} description={current?.displayName || undefined} size="md">
        {current ? (
          <MailboxManager
            key={current.id}
            mailbox={current}
            onChanged={(mailbox) => {
              setManaged(mailbox);
              list.reload();
            }}
            onDeleted={(result) => {
              setManagingId(null);
              setDeleted(result);
              list.reload();
            }}
          />
        ) : null}
      </Dialog>
    </>
  );
}

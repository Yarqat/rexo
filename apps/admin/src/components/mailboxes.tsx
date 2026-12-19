"use client";

import Link from "next/link";
import { CircleCheck, ExternalLink, Inbox, Info, LogIn, PauseCircle, Plus, Printer, SendHorizontal, Settings2, Trash2, TriangleAlert } from "lucide-react";
import { useId, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { DeletedMailbox, Domain, EncryptionChoice, Mailbox } from "@/lib/api/types";
import { confirmsAddress, ENCRYPTION_CHOICES, encryptionPill, resetNeedsConfirmation } from "@/lib/encryption";
import { NOT_MEASURED, formatDate, formatMb, measuredLabel, quotaLevel, quotaPercent } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { useUrlParam } from "@/lib/url-params";
import { accessPills } from "@/lib/mailbox-access";
import { checkLocalPart, checkPassword, checkQuotaMb, collect } from "@/lib/validate";
import { webmailSignInUrl } from "@/lib/webmail";
import { ConfirmDialog, Dialog } from "./dialog";
import { EncryptionBadge } from "./encryption";
import { MailboxAppPasswords } from "./identity/app-passwords";
import { MailboxAccessPanel } from "./mailbox-access";
import { useScope } from "./shell";
import { DelegatesPanel } from "./sharing/delegates";
import { EmptyState } from "./states";
import { FilterSelect, ListCard, type Column } from "./table";
import { useToast } from "./toast";
import {
  Badge,
  Button,
  buttonClass,
  CopyButton,
  CopyValue,
  cx,
  FormError,
  InfoTip,
  LinkButton,
  Meter,
  Notice,
  PasswordField,
  SelectField,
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

/**
 * Opens webmail's sign-in page for this mailbox in a new tab, with the address
 * filled in. A plain link: webmail lives outside the panel's /admin path.
 */
function OpenWebmail({ mailbox, className }: { mailbox: Mailbox; className?: string }) {
  // Nothing to open while the mailbox's webmail sign-in is off (an SMTP-only device, for example).
  if (!mailbox.canLogin || !mailbox.loginWebmail) return null;
  return (
    <a
      href={webmailSignInUrl(mailbox.address)}
      target="_blank"
      rel="noopener"
      aria-label={`Open webmail for ${mailbox.address} in a new tab`}
      title={`Open webmail for ${mailbox.address}`}
      className={buttonClass("outline", "sm", className)}
    >
      <ExternalLink className="size-4" aria-hidden />
      <span className="max-sm:sr-only">Open webmail</span>
    </a>
  );
}

type ManagerTab = "details" | "access" | "password" | "delegates" | "app-passwords";

const MANAGER_TABS: { id: ManagerTab; label: string }[] = [
  { id: "details", label: "Details" },
  { id: "access", label: "Access" },
  { id: "password", label: "Password" },
  { id: "delegates", label: "Delegates" },
  { id: "app-passwords", label: "App passwords" },
];

/** Space used, as one line and a slim bar. The long story sits behind an "i". */
function StorageSummary({ mailbox }: { mailbox: Mailbox }) {
  const percent = quotaPercent(mailbox.usedMb, mailbox.quotaMb);
  const level = quotaLevel(percent);
  const measured = measuredLabel(mailbox.usageUpdatedAt);
  const limit = mailbox.quotaMb > 0 ? formatMb(mailbox.quotaMb) : null;
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2">
        <h3 className="label text-[0.6875rem] text-muted">Storage</h3>
        {percent !== null ? <span className="nums text-xs text-muted">{percent}%</span> : null}
      </div>
      <p className="nums mt-1.5 flex items-center gap-1 text-sm font-semibold">
        {mailbox.usedMb === null ? (
          <>
            {NOT_MEASURED}
            <InfoTip label="Why storage is not measured yet">
              {mailbox.usageUpdatedAt
                ? `The server's last count (${measured}) does not include this mailbox or is too old to show. The figure appears after the next count.`
                : "The server has not counted mailbox sizes yet. The figure appears after its first count, a few minutes after the mail services start."}
            </InfoTip>
          </>
        ) : limit ? (
          <span>
            {formatMb(mailbox.usedMb)} <span className="font-normal text-muted">of {limit}</span>
          </span>
        ) : (
          <span>
            {formatMb(mailbox.usedMb)} <span className="font-normal text-muted">used, no limit</span>
          </span>
        )}
      </p>
      <div className="mt-2">
        {percent !== null ? (
          <Meter percent={percent} tone={level === "full" ? "danger" : level === "high" ? "warn" : "brand"} label="Space used" />
        ) : (
          <div className="h-1.5 w-full rounded-full bg-line" aria-hidden />
        )}
      </div>
      {level === "full" ? (
        <p className="mt-1.5 text-xs text-danger">Full or nearly full. New mail may be refused.</p>
      ) : mailbox.usedMb !== null && measured ? (
        <p className="mt-1.5 text-xs text-muted">Last {measured}.</p>
      ) : null}
    </div>
  );
}

/** Kept apart from the everyday settings, at the foot of the side column (and of Details on phones). */
function DeleteMailbox({ onDelete, className }: { onDelete: () => void; className?: string }) {
  return (
    <div className={className}>
      <Button variant="danger-outline" size="sm" icon={Trash2} className="w-full" onClick={onDelete}>
        Delete mailbox
      </Button>
      <p className="mt-2 text-xs text-muted">The address goes at once. Its mail stays on the server&apos;s disk.</p>
    </div>
  );
}

function ManagerTabs({ current, onChange, idFor }: { current: ManagerTab; onChange: (tab: ManagerTab) => void; idFor: (tab: ManagerTab) => string }) {
  const refs = useRef<Partial<Record<ManagerTab, HTMLButtonElement | null>>>({});
  const go = (index: number) => {
    const next = MANAGER_TABS[(index + MANAGER_TABS.length) % MANAGER_TABS.length]!.id;
    onChange(next);
    refs.current[next]?.focus();
  };
  const at = MANAGER_TABS.findIndex((tab) => tab.id === current);
  return (
    <div
      role="tablist"
      aria-label="Mailbox settings"
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-3 sm:px-4"
      onKeyDown={(event) => {
        const moves: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: MANAGER_TABS.length - 1 };
        if (event.key in moves) {
          event.preventDefault();
          go(moves[event.key]!);
        }
      }}
    >
      {MANAGER_TABS.map((tab) => {
        const active = tab.id === current;
        return (
          <button
            key={tab.id}
            ref={(element) => {
              refs.current[tab.id] = element;
            }}
            type="button"
            role="tab"
            id={`${idFor(tab.id)}-tab`}
            aria-selected={active}
            aria-controls={`${idFor(tab.id)}-panel`}
            tabIndex={active ? 0 : -1}
            data-autofocus={active ? "" : undefined}
            onClick={() => onChange(tab.id)}
            className={cx(
              "-mb-px shrink-0 whitespace-nowrap rounded-t-lg border-b-2 px-3 py-3 text-sm font-semibold transition-colors",
              active ? "border-brand text-brand-text" : "border-transparent text-muted hover:text-ink",
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

/** Everything that can be done to one mailbox, in one place: a side column and a tab per job. */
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
  const [tab, setTab] = useState<ManagerTab>("details");
  // A tab is built the first time it is opened and then kept, so nothing typed in it is lost on switching.
  const [opened, setOpened] = useState<Set<ManagerTab>>(() => new Set(["details"]));
  const baseId = useId();
  const idFor = (id: ManagerTab) => `${baseId}-${id}`;

  const openTab = (next: ManagerTab) => {
    setTab(next);
    setOpened((seen) => (seen.has(next) ? seen : new Set(seen).add(next)));
  };

  const save = useAction(api.mailboxes.update);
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

  // encrypted-storage: a reset locks the encrypted mail, so the address must be typed first.
  const [confirmAddress, setConfirmAddress] = useState("");
  const [confirmError, setConfirmError] = useState<string | undefined>();
  const needsConfirm = resetNeedsConfirmation(mailbox.encryption);
  const choose = useAction(api.mailboxEncryption.update);

  const resetPassword = async () => {
    const problem = checkPassword(password, "mailbox");
    setPasswordError(problem ?? undefined);
    setPasswordSet(false);
    const confirmProblem = needsConfirm && !confirmsAddress(confirmAddress, mailbox.address) ? `Type ${mailbox.address} to confirm.` : undefined;
    setConfirmError(confirmProblem);
    if (problem || confirmProblem) return;
    const result = await reset.run(mailbox.id, password, needsConfirm ? confirmAddress.trim() : undefined);
    if (result.ok) {
      setPasswordSet(true);
      setConfirmAddress("");
      if (needsConfirm) onChanged(await api.mailboxes.get(mailbox.id));
    }
  };

  const setEncryptionChoice = async (choice: EncryptionChoice) => {
    const result = await choose.run(mailbox.id, { choice });
    if (result.ok) {
      onChanged({ ...mailbox, encryption: result.value });
      toast(
        result.value.state === "waiting"
          ? `${mailbox.address} will be encrypted after the person's next sign-in.`
          : result.value.state === "on"
            ? `New mail for ${mailbox.address} is stored encrypted.`
            : `New mail for ${mailbox.address} is stored unencrypted.`,
      );
    }
  };

  const panel = (id: ManagerTab, children: React.ReactNode) =>
    opened.has(id) ? (
      <div
        key={id}
        role="tabpanel"
        id={`${idFor(id)}-panel`}
        aria-labelledby={`${idFor(id)}-tab`}
        hidden={tab !== id}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-5 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand sm:px-6"
      >
        {children}
      </div>
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <aside className="flex shrink-0 flex-col gap-5 border-b border-line bg-blush px-5 py-4 sm:px-6 md:w-64 md:border-b-0 md:border-r md:py-5">
        <StorageSummary mailbox={mailbox} />
        <dl className="grid gap-3 text-sm max-md:hidden">
          <div>
            <dt className="label text-[0.6875rem] text-muted">Space limit</dt>
            <dd className="nums mt-0.5">{mailbox.quotaMb > 0 ? formatMb(mailbox.quotaMb) : "No limit"}</dd>
          </div>
          <div>
            <dt className="label text-[0.6875rem] text-muted">Created</dt>
            <dd className="mt-0.5">{formatDate(mailbox.createdAt)}</dd>
          </div>
        </dl>
        <DeleteMailbox onDelete={() => setConfirmDelete(true)} className="mt-auto border-t border-line pt-4 max-md:hidden" />
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ManagerTabs current={tab} onChange={openTab} idFor={idFor} />

        {panel(
          "details",
          <>
            <form
              noValidate
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void saveDetails();
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  label="Name"
                  value={displayName}
                  onChange={setDisplayName}
                  autoComplete="off"
                  error={detailErrors.displayName ?? save.error?.fields.displayName}
                  hint="The person or team who uses it."
                />
                <TextField
                  label="Space limit"
                  value={quota}
                  onChange={setQuota}
                  inputMode="numeric"
                  suffix="MB"
                  error={detailErrors.quotaMb ?? save.error?.fields.quotaMb}
                  hint="1024 MB is 1 GB. 0 means no limit."
                />
              </div>
              <FormError error={save.error} known={["displayName", "quotaMb"]} />
              <div>
                <Button type="submit" variant="outline" busy={save.busy}>
                  Save details
                </Button>
              </div>
            </form>
            <DeleteMailbox onDelete={() => setConfirmDelete(true)} className="mt-8 border-t border-line pt-5 md:hidden" />
          </>,
        )}

        {panel(
          "access",
          <div className="flex flex-col gap-5">
            <MailboxAccessPanel mailbox={mailbox} onChanged={onChanged} />
            {/* encrypted-storage */}
            <div className="flex flex-col gap-3 border-t border-line pt-5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold">Encrypted storage</h3>
                <EncryptionBadge encryption={mailbox.encryption} />
              </div>
              <p className="prose-body text-sm text-muted">{encryptionPill(mailbox.encryption).hint}</p>
              <div className="sm:max-w-xs">
                <SelectField
                  label="For this mailbox"
                  value={mailbox.encryption.choice}
                  onChange={(value) => void setEncryptionChoice(value as EncryptionChoice)}
                  options={ENCRYPTION_CHOICES}
                  disabled={choose.busy}
                  hint="Turning it off stops encrypting new mail. Mail already encrypted stays encrypted and readable by its owner."
                />
              </div>
              <FormError error={choose.error} />
            </div>
          </div>,
        )}

        {panel(
          "password",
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
              hint="The old one stops working at once. Mail apps will ask for the new one."
            />
            {needsConfirm ? (
              <>
                <Notice tone="warn" icon={TriangleAlert} title="This mailbox's encrypted mail will become unreadable">
                  {mailbox.address} stores its mail encrypted with a key that only the person&apos;s own password opens. After this reset that
                  mail stays unreadable unless the person has their recovery key, which they enter in webmail at their next sign-in.
                  {mailbox.encryption.recoveryKeySaved
                    ? " They confirmed saving a recovery key."
                    : " They have not confirmed saving a recovery key, so the mail may be lost for good."}{" "}
                  New mail keeps arriving encrypted. If the person still knows their password, let them change it in webmail instead.
                </Notice>
                <TextField
                  label={`Type ${mailbox.address} to confirm`}
                  value={confirmAddress}
                  onChange={setConfirmAddress}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  error={confirmError ?? reset.error?.fields.confirmAddress}
                />
              </>
            ) : null}
            <FormError error={reset.error} known={["password", "confirmAddress"]} />
            {passwordSet ? (
              <Notice tone="pass" icon={CircleCheck} title="Password changed">
                Copy it now and pass it on safely. It is not shown again.
                <div className="mt-3">
                  <CopyValue label="New password" value={password} />
                </div>
              </Notice>
            ) : null}
            <div>
              <Button type="submit" variant="outline" busy={reset.busy} disabled={needsConfirm && !confirmsAddress(confirmAddress, mailbox.address)}>
                {needsConfirm ? "Reset password and lock encrypted mail" : "Set new password"}
              </Button>
            </div>
          </form>,
        )}

        {/* sharing */}
        {panel("delegates", <DelegatesPanel mailbox={mailbox} />)}

        {/* identity */}
        {panel("app-passwords", <MailboxAppPasswords mailbox={mailbox} />)}
      </div>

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

const PILL_ICONS: Record<string, typeof LogIn> = {
  "no-sign-in": LogIn,
  "smtp-only": Printer,
  limited: LogIn,
  "no-send": SendHorizontal,
  "no-receive": PauseCircle,
};

function MailboxStatus({ mailbox }: { mailbox: Mailbox }) {
  const pills = accessPills(mailbox);
  if (pills.length === 0) {
    return (
      <Badge tone="pass" icon={CircleCheck}>
        Active
      </Badge>
    );
  }
  return (
    <span className="flex flex-wrap gap-1.5">
      {pills.map((pill) => (
        <Badge key={pill.id} tone={pill.tone} icon={PILL_ICONS[pill.id]}>
          {pill.label}
        </Badge>
      ))}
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
  // search: "New mailbox" arrives as ?new=1, a mailbox result as ?open=<id> (with ?q=).
  useUrlParam("new", () => setCreating(!domain), { consume: true });
  useUrlParam("open", (id) => setManagingId(domain ? null : id), { consume: true });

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
            {accessPills(mailbox).length === 0 ? null : <MailboxStatus mailbox={mailbox} />}
          </div>
        </div>
      ),
    },
    { id: "usage", header: "Space used", hideBelow: "md", cell: (mailbox) => <Usage mailbox={mailbox} /> },
    { id: "status", header: "Status", hideBelow: "md", cell: (mailbox) => <MailboxStatus mailbox={mailbox} /> },
    // encrypted-storage
    { id: "encryption", header: "Encryption", hideBelow: "lg", cell: (mailbox) => <EncryptionBadge encryption={mailbox.encryption} /> },
    {
      id: "actions",
      header: "Manage",
      align: "right",
      cell: (mailbox) => (
        <div className="flex items-center justify-end gap-2">
          <OpenWebmail mailbox={mailbox} />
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
        </div>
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

      <Dialog
        open={current !== null}
        onClose={() => setManagingId(null)}
        title={current?.address ?? "Mailbox"}
        description={current?.displayName || undefined}
        badge={
          current ? (
            <span className="flex flex-wrap gap-1.5">
              <MailboxStatus mailbox={current} />
              <EncryptionBadge encryption={current.encryption} />
            </span>
          ) : null
        }
        actions={current ? <OpenWebmail mailbox={current} /> : null}
        size="xl"
        fill
        focusField={false}
      >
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

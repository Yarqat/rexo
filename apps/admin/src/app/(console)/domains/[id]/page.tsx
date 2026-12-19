"use client";

import { useParams, useRouter } from "next/navigation";
import { CircleAlert, CircleCheck, Globe, KeyRound, Pause, Play, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { AliasesPanel } from "@/components/aliases";
import { useMe } from "@/components/auth";
import { ConfirmDialog } from "@/components/dialog";
import { DnsPanel, DomainStatusBadge, VerifyPanel, isCorrect } from "@/components/domain-parts";
import { MailboxesPanel } from "@/components/mailboxes";
import { DomainRelayCard, MtaStsCard, SpamPolicyCard } from "@/components/mail-ops/domain-cards";
import { ReportsPanel } from "@/components/mail-ops/reports";
import { SendsFromCard } from "@/components/network/sends-from";
import { useScope } from "@/components/shell";
import { DetailView } from "@/components/states";
import { useToast } from "@/components/toast";
import {
  Button,
  Card,
  CardHeader,
  CopyValue,
  DefinitionList,
  FormError,
  Notice,
  PageHeader,
  Switch,
  TextField,
  cx,
} from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { DeletedDomain, DkimRotation, Domain } from "@/lib/api/types";
import { formatCount, formatDate, formatQuota, plural } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import { checkQuotaMb } from "@/lib/validate";

type TabId = "overview" | "dns" | "mailboxes" | "aliases" | "reports" | "settings";

const TAB_LABEL: Record<TabId, string> = {
  overview: "Overview",
  dns: "DNS records",
  mailboxes: "Mailboxes",
  aliases: "Aliases",
  reports: "Reports",
  settings: "Settings",
};

function Tabs({ tabs, current, onChange }: { tabs: TabId[]; current: TabId; onChange: (tab: TabId) => void }) {
  const refs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
  const move = (delta: number) => {
    const next = tabs[(tabs.indexOf(current) + delta + tabs.length) % tabs.length];
    onChange(next);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Domain sections"
      className="mb-6 flex gap-1 overflow-x-auto border-b border-line"
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") move(1);
        if (event.key === "ArrowLeft") move(-1);
      }}
    >
      {tabs.map((tab) => {
        const active = tab === current;
        return (
          <button
            key={tab}
            ref={(element) => {
              refs.current[tab] = element;
            }}
            type="button"
            role="tab"
            id={`tab-${tab}`}
            aria-selected={active}
            aria-controls={`panel-${tab}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(tab)}
            className={cx(
              "-mb-px shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-semibold transition-colors",
              active ? "border-brand text-brand-text" : "border-transparent text-muted hover:text-ink",
            )}
          >
            {TAB_LABEL[tab]}
          </button>
        );
      })}
    </div>
  );
}

function DnsSummary({ domainId, onOpen }: { domainId: string; onOpen: () => void }) {
  const dns = useQuery(`dns-summary:${domainId}`, () => api.domains.dns(domainId));
  if (dns.loading) return <p className="text-sm text-muted">Checking DNS records…</p>;
  if (dns.error || !dns.data) {
    return (
      <Notice tone="warn" icon={CircleAlert} title="DNS records could not be checked">
        {dns.error?.message} Open the DNS records tab to try again.
      </Notice>
    );
  }
  const total = dns.data.records.length;
  const wrong = dns.data.records.filter((record) => !isCorrect(record));
  return wrong.length === 0 ? (
    <Notice tone="pass" icon={CircleCheck} title={`All ${total} DNS records are correct`} />
  ) : (
    <Notice
      tone="warn"
      icon={CircleAlert}
      title={`${wrong.length} of ${total} DNS records need${wrong.length === 1 ? "s" : ""} attention: ${wrong.map((record) => record.type).join(", ")}`}
    >
      Mail may be rejected or treated as spam until they are fixed.
      <div className="mt-3">
        <Button variant="outline" size="sm" onClick={onOpen}>
          See how to fix them
        </Button>
      </div>
    </Notice>
  );
}

function QuotaForm({ domain, onSaved }: { domain: Domain; onSaved: () => void }) {
  const toast = useToast();
  const [quota, setQuota] = useState(String(domain.defaultQuotaMb));
  const [quotaError, setQuotaError] = useState<string | undefined>();
  const save = useAction(api.domains.update);

  const submit = async () => {
    const problem = checkQuotaMb(quota);
    setQuotaError(problem ?? undefined);
    if (problem) return;
    const result = await save.run(domain.id, { defaultQuotaMb: Number(quota) });
    if (result.ok) {
      toast("Default mailbox space saved.");
      onSaved();
    }
  };

  return (
    <form
      noValidate
      className="flex max-w-md flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField
        label="Space for each new mailbox"
        value={quota}
        onChange={setQuota}
        inputMode="numeric"
        suffix="MB"
        error={quotaError ?? save.error?.fields.defaultQuotaMb}
        hint="1024 MB is 1 GB. Enter 0 for no limit. Existing mailboxes keep the space they have."
      />
      <FormError error={save.error} known={["defaultQuotaMb"]} />
      <div>
        <Button type="submit" variant="outline" busy={save.busy} disabled={quota.trim() === String(domain.defaultQuotaMb)}>
          Save
        </Button>
      </div>
    </form>
  );
}

function CatchAllSwitch({ domain, onSaved }: { domain: Domain; onSaved: () => void }) {
  const toast = useToast();
  const [confirmOn, setConfirmOn] = useState(false);
  const save = useAction(api.domains.update);

  const turnOff = async () => {
    const result = await save.run(domain.id, { catchAllEnabled: false });
    if (result.ok) {
      toast("Catch-all is no longer allowed for this domain.");
      onSaved();
    }
  };

  return (
    <div className="flex flex-col gap-4 p-5">
      <Switch
        label="Allow a catch-all alias"
        description="A catch-all accepts mail for every address on this domain that does not exist. It is off unless you turn it on. Turning it on only allows one to be created, on the Aliases tab."
        checked={domain.catchAllEnabled}
        busy={save.busy}
        // Turning it on is the risky direction, so that one asks first.
        onChange={(value) => (value ? setConfirmOn(true) : void turnOff())}
      />
      <Notice tone="warn" icon={CircleAlert} title="Think twice before using a catch-all">
        Spammers send to made-up addresses all the time, and a catch-all accepts every one of them. It also delivers mail that was simply
        mistyped, which may be private and meant for someone else, to whoever reads the catch-all.
      </Notice>
      <FormError error={save.error} />
      <ConfirmDialog
        open={confirmOn}
        onClose={() => setConfirmOn(false)}
        title="Allow a catch-all on this domain?"
        confirmLabel="Allow catch-all"
        danger={false}
        onConfirm={async () => {
          await api.domains.update(domain.id, { catchAllEnabled: true });
          toast("A catch-all alias may now be created for this domain, on the Aliases tab.");
          onSaved();
        }}
      >
        A catch-all alias on <strong>{domain.displayName}</strong> will receive mail sent to any address that does not exist there:
        spam aimed at guessed addresses, and mistyped mail that may be private. Nothing changes until you also create the catch-all
        alias.
      </ConfirmDialog>
    </div>
  );
}

function DomainDetail({ domain, reload }: { domain: Domain; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const me = useMe();
  const { orgName, reloadOrganizations } = useScope();
  const canManage = can(me.roles, "domains.manage");
  const tabs: TabId[] = canManage
    ? ["overview", "dns", "mailboxes", "aliases", "reports", "settings"]
    : ["overview", "dns", "mailboxes", "aliases", "reports"];

  // The open tab is kept in the address (#dns) so links and reloads return to it.
  const [tab, setTabState] = useState<TabId>(() => {
    const hash = window.location.hash.slice(1) as TabId;
    return tabs.includes(hash) ? hash : "overview";
  });
  const setTab = (next: TabId) => {
    setTabState(next);
    window.history.replaceState(null, "", next === "overview" ? window.location.pathname : `#${next}`);
  };

  const [confirm, setConfirm] = useState<"rotate" | "suspend" | "resume" | "delete" | null>(null);
  const [rotation, setRotation] = useState<DkimRotation | null>(null);
  // `verifiedAt`, not `status`: a suspended domain reports "suspended" whether or not it was ever verified.
  const unverified = domain.verifiedAt === null;
  const suspended = domain.status === "suspended";
  const { mailboxes, aliases } = domain.counts;
  const hasContents = mailboxes > 0 || aliases > 0;
  const idn = domain.displayName !== domain.name;

  return (
    <>
      <PageHeader
        icon={Globe}
        tone="mint"
        title={domain.displayName}
        description={idn ? `Stored and shown in DNS as ${domain.name}.` : undefined}
        badge={<DomainStatusBadge status={domain.status} />}
        back={{ href: "/domains", label: "Domains" }}
      />
      <Tabs tabs={tabs} current={tab} onChange={setTab} />

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="flex flex-col gap-6">
        {tab === "overview" ? (
          <>
            {suspended ? (
              <Notice tone="danger" icon={CircleAlert} title="This domain is suspended">
                It does not receive or send mail and its mailboxes cannot sign in. Nothing has been deleted.
                {canManage ? " You can resume it under Settings." : " Ask an administrator of this organisation to resume it."}
              </Notice>
            ) : null}
            {unverified ? (
              <Card>
                <CardHeader title="Prove you own this domain" description="Until this is done the domain cannot receive or send mail." />
                <div className="max-w-xl p-5">
                  <VerifyPanel
                    domain={domain}
                    onVerified={() => {
                      toast(`${domain.displayName} is verified.`);
                      reload();
                    }}
                  />
                </div>
              </Card>
            ) : (
              <DnsSummary domainId={domain.id} onOpen={() => setTab("dns")} />
            )}
            <Card className="p-5">
              <DefinitionList
                items={[
                  { term: "Organisation", value: orgName(domain.organizationId) ?? "Unknown" },
                  { term: "Added", value: formatDate(domain.createdAt) },
                  { term: "Verified", value: domain.verifiedAt ? formatDate(domain.verifiedAt) : "Not yet" },
                  { term: "Mailboxes", value: <span className="nums">{formatCount(mailboxes)}</span> },
                  { term: "Aliases", value: <span className="nums">{formatCount(aliases)}</span> },
                  { term: "Space for each new mailbox", value: formatQuota(domain.defaultQuotaMb) },
                ]}
              />
            </Card>
          </>
        ) : null}

        {tab === "dns" ? (
          <>
            {unverified ? (
              <Notice tone="warn" icon={CircleAlert} title="Ownership is not proven yet">
                You can add these records now, but the domain will not receive or send mail until it is verified on the Overview tab.
              </Notice>
            ) : null}
            {rotation ? (
              <Notice tone="brand" icon={KeyRound} title="Publish the new DKIM record">
                {rotation.message}
                <div className="mt-3 grid gap-3">
                  <CopyValue label="TXT record name" value={rotation.record.name} copyLabel="Copy the new DKIM record name" />
                  <CopyValue label="Value" value={rotation.record.value} copyLabel="Copy the new DKIM record value" />
                </div>
              </Notice>
            ) : null}
            {/* A new key means a new expected record, so start the check again. */}
            <DnsPanel key={rotation?.selector ?? "current"} domainId={domain.id} />
            <MtaStsCard domain={domain} canEdit={canManage} />
          </>
        ) : null}

        {tab === "mailboxes" ? <MailboxesPanel domain={domain} /> : null}
        {tab === "aliases" ? <AliasesPanel domain={domain} /> : null}
        {tab === "reports" ? <ReportsPanel domain={domain} /> : null}

        {tab === "settings" && canManage ? (
          <>
            <Card>
              <CardHeader title="Default mailbox space" />
              <QuotaForm key={domain.defaultQuotaMb} domain={domain} onSaved={reload} />
            </Card>

            <Card>
              <CardHeader title="Catch-all" />
              <CatchAllSwitch domain={domain} onSaved={reload} />
            </Card>

            <SpamPolicyCard domain={domain} />
            <DomainRelayCard domain={domain} canEdit={canManage} />
            {/* multi-ip: owner only; renders nothing for anyone else. */}
            <SendsFromCard kind="domain" id={domain.id} />

            <Card>
              <CardHeader
                title="DKIM signing key"
                description={
                  domain.dkimSelector
                    ? `Outgoing mail is signed with this key so receivers can confirm it is really from you. Current selector: ${domain.dkimSelector}.`
                    : "Outgoing mail is signed with a key so receivers can confirm it is really from you. This domain has no key yet."
                }
              />
              <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                  Replace the key if you think it has leaked, or as a yearly routine. You will need to add one new DNS record afterwards. The
                  old key keeps working for 7 days.
                </p>
                <Button variant="outline" icon={KeyRound} onClick={() => setConfirm("rotate")}>
                  {domain.dkimSelector ? "Replace DKIM key" : "Create DKIM key"}
                </Button>
              </div>
            </Card>

            <Card>
              <CardHeader title="Suspend or delete" />
              <div className="flex flex-col divide-y divide-line">
                <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                  <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                    {suspended
                      ? "This domain is suspended. Resume it to receive and send mail and allow sign-in again."
                      : "Suspending stops sign-in, sending and delivery for this domain. Nothing is deleted."}
                  </p>
                  {suspended ? (
                    <Button variant="outline" icon={Play} onClick={() => setConfirm("resume")}>
                      Resume domain
                    </Button>
                  ) : (
                    <Button variant="danger-outline" icon={Pause} onClick={() => setConfirm("suspend")}>
                      Suspend domain
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                  <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                    {hasContents
                      ? `Deleting this domain also deletes its ${plural(mailboxes, "mailbox", "mailboxes")} and ${plural(aliases, "alias", "aliases")}. This cannot be undone.`
                      : "This domain has no mailboxes or aliases. Deleting it cannot be undone."}
                  </p>
                  <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirm("delete")}>
                    Delete domain
                  </Button>
                </div>
              </div>
            </Card>
          </>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirm === "rotate"}
        onClose={() => setConfirm(null)}
        title={domain.dkimSelector ? "Replace the DKIM key?" : "Create a DKIM key?"}
        confirmLabel={domain.dkimSelector ? "Replace key" : "Create key"}
        danger={false}
        onConfirm={async () => {
          setRotation(await api.domains.rotateDkim(domain.id));
          toast("New DKIM key created. Add its record to your DNS.");
          reload();
          setTab("dns");
        }}
      >
        A new signing key will be made for <strong>{domain.displayName}</strong>. You must then add a new DKIM record to the domain&apos;s DNS.
        Mail keeps being signed with the old key until the new record is seen in a DNS check, and the old key is kept for 7 days.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "suspend"}
        onClose={() => setConfirm(null)}
        title="Suspend this domain?"
        confirmLabel="Suspend domain"
        onConfirm={async () => {
          await api.domains.update(domain.id, { suspended: true });
          toast(`${domain.displayName} is suspended.`);
          reload();
        }}
      >
        <strong>{domain.displayName}</strong> will stop receiving and sending mail, and people with mailboxes on it will not be able to sign
        in, until you resume it. Mail sent to it in the meantime is turned away. Existing mail is kept.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "resume"}
        onClose={() => setConfirm(null)}
        title="Resume this domain?"
        confirmLabel="Resume domain"
        danger={false}
        onConfirm={async () => {
          await api.domains.update(domain.id, { suspended: false });
          toast(`${domain.displayName} is active again.`);
          reload();
        }}
      >
        <strong>{domain.displayName}</strong> will receive and send mail again and its mailboxes will be able to sign in.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "delete"}
        onClose={() => setConfirm(null)}
        title="Delete this domain?"
        confirmLabel={hasContents ? "Delete domain and everything in it" : "Delete domain"}
        typeToConfirm={domain.displayName}
        onConfirm={async () => {
          let deleted: DeletedDomain;
          try {
            // `force` is only sent for what this dialog has named. If mailboxes or
            // aliases were added since, the API refuses and the counts are refreshed.
            deleted = await api.domains.remove(domain.id, { force: hasContents });
          } catch (caught) {
            if (toApiError(caught).code === "domain_not_empty") reload();
            throw caught;
          }
          // The API's own sentence: it names the folder that still holds the mail.
          toast(deleted.message);
          reloadOrganizations();
          router.replace("/domains");
        }}
      >
        <strong>{domain.displayName}</strong> will be permanently deleted
        {hasContents ? (
          <>
            , together with:
            <ul className="mt-2 list-disc pl-5">
              <li>
                <strong>{plural(mailboxes, "mailbox", "mailboxes")}</strong>, which will stop receiving mail and can no longer be signed in
                to
              </li>
              <li>
                <strong>{plural(aliases, "alias", "aliases")}</strong>
              </li>
              <li>its DKIM signing keys, and the access of any administrator limited to this domain</li>
            </ul>
            <p className="mt-2">
              Their mail is <strong>not</strong> erased: it stays on the server&apos;s disk under{" "}
              <code className="font-mono text-xs">/var/vmail/{domain.name}/</code> until someone removes that folder.
            </p>
          </>
        ) : (
          <>. It has no mailboxes or aliases. Its DKIM signing keys go with it, and so does the access of any administrator limited to this domain.</>
        )}
      </ConfirmDialog>
    </>
  );
}

export default function DomainPage() {
  const { id } = useParams<{ id: string }>();
  const domain = useQuery(`domain:${id}`, () => api.domains.get(id));
  return (
    <DetailView query={domain} title="Domain" icon={Globe} back={{ href: "/domains", label: "Domains" }}>
      {(data) => <DomainDetail domain={data} reload={domain.reload} />}
    </DetailView>
  );
}

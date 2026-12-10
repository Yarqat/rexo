"use client";

import { useParams, useRouter } from "next/navigation";
import { CircleAlert, CircleCheck, Globe, KeyRound, Pause, Play, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { AliasesPanel } from "@/components/aliases";
import { useMe } from "@/components/auth";
import { ConfirmDialog } from "@/components/dialog";
import { DnsPanel, DomainStatusBadge, VerifyPanel } from "@/components/domain-parts";
import { MailboxesPanel } from "@/components/mailboxes";
import { useScope } from "@/components/shell";
import { DetailView } from "@/components/states";
import { useToast } from "@/components/toast";
import { Button, Card, CardHeader, DefinitionList, FormError, Notice, PageHeader, TextField, cx } from "@/components/ui";
import { api } from "@/lib/api";
import type { Domain } from "@/lib/api/types";
import { formatCount, formatDate, formatQuota } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import { checkQuotaMb } from "@/lib/validate";

type TabId = "overview" | "dns" | "mailboxes" | "aliases" | "settings";

const TAB_LABEL: Record<TabId, string> = {
  overview: "Overview",
  dns: "DNS records",
  mailboxes: "Mailboxes",
  aliases: "Aliases",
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
  const wrong = dns.data.records.filter((record) => record.status !== "ok");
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

function DomainDetail({ domain, reload }: { domain: Domain; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const me = useMe();
  const { orgName, reloadOrganizations } = useScope();
  const canManage = can(me.roles, "domains.manage");
  const tabs: TabId[] = canManage ? ["overview", "dns", "mailboxes", "aliases", "settings"] : ["overview", "dns", "mailboxes", "aliases"];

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
  const [rotated, setRotated] = useState(false);
  const pending = domain.status === "pending";
  const suspended = domain.status === "suspended";

  return (
    <>
      <PageHeader
        icon={Globe}
        tone="mint"
        title={domain.name}
        badge={<DomainStatusBadge status={domain.status} />}
        back={{ href: "/domains", label: "Domains" }}
      />
      <Tabs tabs={tabs} current={tab} onChange={setTab} />

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="flex flex-col gap-6">
        {tab === "overview" ? (
          <>
            {suspended ? (
              <Notice tone="danger" icon={CircleAlert} title="This domain is suspended">
                It does not receive mail and its mailboxes cannot sign in. Nothing has been deleted.
                {canManage ? " You can resume it under Settings." : " Ask an administrator of this organisation to resume it."}
              </Notice>
            ) : null}
            {pending ? (
              <Card>
                <CardHeader
                  title="Prove you own this domain"
                  description="Until this is done the domain cannot receive mail."
                />
                <div className="max-w-xl p-5">
                  <VerifyPanel
                    domain={domain}
                    onVerified={() => {
                      toast(`${domain.name} is verified.`);
                      reload();
                    }}
                  />
                </div>
              </Card>
            ) : null}
            {domain.status === "verified" ? <DnsSummary domainId={domain.id} onOpen={() => setTab("dns")} /> : null}
            <Card className="p-5">
              <DefinitionList
                items={[
                  { term: "Organisation", value: orgName(domain.organizationId) ?? "Unknown" },
                  { term: "Added", value: formatDate(domain.createdAt) },
                  { term: "Mailboxes", value: <span className="nums">{formatCount(domain.counts.mailboxes)}</span> },
                  { term: "Aliases", value: <span className="nums">{formatCount(domain.counts.aliases)}</span> },
                  { term: "Space for each new mailbox", value: formatQuota(domain.defaultQuotaMb) },
                ]}
              />
            </Card>
          </>
        ) : null}

        {tab === "dns" ? (
          <>
            {pending ? (
              <Notice tone="warn" icon={CircleAlert} title="Ownership is not proven yet">
                You can add these records now, but the domain will not receive mail until it is verified on the Overview tab.
              </Notice>
            ) : null}
            {rotated ? (
              <Notice tone="brand" icon={KeyRound} title="A new DKIM key is in use">
                Add the DKIM record shown below to your DNS. Leave the old DKIM record in place for 7 days, then remove it.
              </Notice>
            ) : null}
            <DnsPanel key={rotated ? "rotated" : "initial"} domainId={domain.id} />
          </>
        ) : null}

        {tab === "mailboxes" ? <MailboxesPanel domain={domain} /> : null}
        {tab === "aliases" ? <AliasesPanel domain={domain} /> : null}

        {tab === "settings" && canManage ? (
          <>
            <Card>
              <CardHeader title="Default mailbox space" />
              <QuotaForm key={domain.defaultQuotaMb} domain={domain} onSaved={reload} />
            </Card>

            <Card>
              <CardHeader
                title="DKIM signing key"
                description="Outgoing mail is signed with this key so receivers can confirm it is really from you."
              />
              <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                  Replace the key if you think it has leaked, or as a yearly routine. You will need to add one new DNS record afterwards. The
                  old key keeps working for 7 days.
                </p>
                <Button variant="outline" icon={KeyRound} onClick={() => setConfirm("rotate")} disabled={pending}>
                  Replace DKIM key
                </Button>
              </div>
              {pending ? <p className="px-5 pb-5 text-sm text-muted">Verify the domain first.</p> : null}
            </Card>

            <Card>
              <CardHeader title="Suspend or delete" />
              <div className="flex flex-col divide-y divide-line">
                {!pending ? (
                  <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                    <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                      {suspended
                        ? "This domain is suspended. Resume it to receive mail and allow sign-in again."
                        : "Suspending stops this domain receiving mail and blocks sign-in for its mailboxes. Nothing is deleted."}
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
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                  <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                    Deleting removes the domain with all its mailboxes, aliases and mail. This cannot be undone.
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
        title="Replace the DKIM key?"
        confirmLabel="Replace key"
        danger={false}
        onConfirm={async () => {
          await api.domains.rotateDkim(domain.id);
          setRotated(true);
          toast("New DKIM key created. Add its record to your DNS.");
          setTab("dns");
        }}
      >
        A new signing key will be made for <strong>{domain.name}</strong>. You must then add a new DKIM record to the domain&apos;s DNS. Until
        you do, some receivers may treat your mail as unsigned. The old key keeps working for 7 days.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "suspend"}
        onClose={() => setConfirm(null)}
        title="Suspend this domain?"
        confirmLabel="Suspend domain"
        onConfirm={async () => {
          await api.domains.update(domain.id, { suspended: true });
          toast(`${domain.name} is suspended.`);
          reload();
        }}
      >
        <strong>{domain.name}</strong> will stop receiving mail, and people with mailboxes on it will not be able to sign in, until you resume
        it. Mail sent to it in the meantime is turned away. Existing mail is kept.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "resume"}
        onClose={() => setConfirm(null)}
        title="Resume this domain?"
        confirmLabel="Resume domain"
        danger={false}
        onConfirm={async () => {
          await api.domains.update(domain.id, { suspended: false });
          toast(`${domain.name} is active again.`);
          reload();
        }}
      >
        <strong>{domain.name}</strong> will receive mail again and its mailboxes will be able to sign in.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "delete"}
        onClose={() => setConfirm(null)}
        title="Delete this domain?"
        confirmLabel="Delete domain"
        typeToConfirm={domain.name}
        onConfirm={async () => {
          await api.domains.remove(domain.id);
          toast(`${domain.name} was deleted.`);
          reloadOrganizations();
          router.replace("/domains");
        }}
      >
        <strong>{domain.name}</strong> will be permanently deleted, together with its {formatCount(domain.counts.mailboxes)} mailboxes,{" "}
        {formatCount(domain.counts.aliases)} aliases and all their mail.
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

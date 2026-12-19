"use client";

import { useRouter } from "next/navigation";
import { CircleAlert, CircleCheck, Info, Plus, RotateCw, Rocket, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { SendingDomain } from "@/lib/api/campaigns-types";
import { formatCount, formatDate, relativeTime } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import { useMe } from "../auth";
import { ConfirmDialog, FormDialog } from "../dialog";
import { DnsRecordCard } from "../domain-parts";
import { useScope } from "../shell";
import { DetailView, EmptyState } from "../states";
import { ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, FormError, LinkButton, Notice, PageHeader, SelectField, TextField } from "../ui";
import { PROVIDER_NAME, Stats, rate } from "./common";
import { SendThroughCard } from "./send-through";

function StatusBadge({ domain }: { domain: SendingDomain }) {
  return domain.status === "verified" ? (
    <Badge tone="pass" icon={CircleCheck}>
      Ready
    </Badge>
  ) : (
    <Badge tone="warn" icon={CircleAlert}>
      DNS records needed
    </Badge>
  );
}

function AddSendingDomain({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (d: SendingDomain) => void }) {
  const { organizationId } = useScope();
  const parents = useQuery(open ? `verified-domains:${organizationId}` : null, () =>
    api.domains.list({ status: "verified", pageSize: 100, ...(organizationId ? { organizationId } : {}) }),
  );
  const [parentId, setParentId] = useState("");
  const [label, setLabel] = useState("news");
  const create = useAction(api.campaigns.sendingDomains.create);
  const domains = parents.data?.items ?? [];
  const parent = domains.find((d) => d.id === parentId) ?? (domains.length === 1 ? domains[0] : undefined);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Add a sending domain"
      description="Campaigns go out from a subdomain with its own DKIM key, so their reputation stays apart from your everyday mail."
      submitLabel="Add sending domain"
      busy={create.busy}
      onSubmit={async () => {
        if (!parent) return;
        const result = await create.run({ parentDomainId: parent.id, name: label.trim().toLowerCase() });
        if (result.ok) onCreated(result.value);
      }}
    >
      {parents.error ? <FormError error={parents.error} /> : null}
      {parents.data && domains.length === 0 ? (
        <Notice tone="warn" icon={Info} title="No verified domain yet">
          A sending domain is a subdomain of one of your verified domains. Add and verify a domain first.
        </Notice>
      ) : null}
      {domains.length > 1 ? (
        <SelectField
          label="Domain"
          value={parentId}
          onChange={setParentId}
          placeholder="Choose a domain"
          options={domains.map((d) => ({ value: d.id, label: d.displayName }))}
          error={create.error?.fields.parentDomainId}
        />
      ) : null}
      <TextField
        label="Subdomain"
        value={label}
        onChange={setLabel}
        suffix={parent ? `.${parent.name}` : undefined}
        autoCapitalize="none"
        spellCheck={false}
        error={create.error?.fields.name}
        hint="Something short such as news, mail or updates. You will add a few DNS records for it."
      />
      <FormError error={create.error} known={["name", "parentDomainId"]} />
    </FormDialog>
  );
}

export function SendingDomainsPanel() {
  const { organizationId } = useScope();
  const router = useRouter();
  const toast = useToast();
  const controls = useListControls();
  const [adding, setAdding] = useState(false);
  // Adding, deleting and warm-up are for administrators; people with campaign access only pick from these.
  const manages = can(useMe().roles, "campaigns.manage");
  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined, organizationId: organizationId || undefined };
  const list = useQuery(`sending-domains:${JSON.stringify(params)}`, () => api.campaigns.sendingDomains.list(params));

  const columns: Column<SendingDomain>[] = [
    {
      id: "name",
      header: "Sending domain",
      cell: (d) => (
        <LinkButton href={`/campaigns/sending-domains/${d.id}`} variant="ghost" size="sm" className="-ml-3.5 max-w-[60vw] truncate">
          {d.name}
        </LinkButton>
      ),
    },
    { id: "status", header: "Status", cell: (d) => <StatusBadge domain={d} /> },
    {
      id: "today",
      header: "Sent today",
      hideBelow: "sm",
      cell: (d) => `${formatCount(d.sentToday)} of ${formatCount(d.todayCap)}`,
    },
    {
      id: "sendThrough",
      header: "Sends through",
      hideBelow: "sm",
      cell: (d) => d.sendThrough?.label ?? "This server",
    },
    {
      id: "warmup",
      header: "Warm-up",
      hideBelow: "md",
      cell: (d) => (d.warmup.enabled ? `Day ${d.warmup.day} of about ${d.warmup.daysToTarget}` : "Off"),
    },
  ];

  return (
    <>
      <PageHeader
        icon={Rocket}
        tone="sun"
        title="Sending domains"
        description="Subdomains campaigns are sent from, each with its own DKIM key, daily limit and warm-up schedule."
        actions={
          manages ? (
            <Button icon={Plus} onClick={() => setAdding(true)}>
              Add sending domain
            </Button>
          ) : undefined
        }
      />
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(d) => d.id}
        caption="Sending domains"
        searchLabel="Search sending domains"
        empty={
          <EmptyState
            icon={Rocket}
            tone="sun"
            title="No sending domain yet"
            action={
              manages ? (
                <Button icon={Plus} onClick={() => setAdding(true)}>
                  Add a sending domain
                </Button>
              ) : undefined
            }
          >
            Campaigns are sent from a subdomain such as news.yourdomain.com, so a problem with a newsletter never affects your everyday
            mail.{manages ? null : " Ask an administrator to add one."}
          </EmptyState>
        }
      />
      <AddSendingDomain
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={(d) => {
          setAdding(false);
          toast(`${d.name} was added. Publish its DNS records next.`);
          router.push(`/campaigns/sending-domains/${d.id}`);
        }}
      />
    </>
  );
}

function WarmupCard({ domain, onChange, manages }: { domain: SendingDomain; onChange: (d: SendingDomain) => void; manages: boolean }) {
  const toast = useToast();
  const [target, setTarget] = useState(String(domain.warmup.target || 5000));
  const [targetError, setTargetError] = useState<string | undefined>();
  const start = useAction(api.campaigns.sendingDomains.startWarmup);
  const stop = useAction(api.campaigns.sendingDomains.stopWarmup);
  const [confirmStop, setConfirmStop] = useState(false);

  return (
    <Card>
      <CardHeader
        title="Warm-up"
        description={
          domain.sendThrough
            ? `Optional while ${domain.sendThrough.label} sends this domain's mail: its addresses already have a history. A new domain still gains from starting small, and the daily limit applies either way.`
            : "A new domain has no history with mail providers. The schedule starts small and raises the daily limit as long as the numbers stay healthy."
        }
      />
      <div className="flex flex-col gap-4 p-5">
        {domain.warmup.enabled ? (
          <>
            <Stats
              items={[
                { label: "Day", value: domain.warmup.day },
                { label: "Today's limit", value: formatCount(domain.todayCap) },
                { label: "Target", value: formatCount(domain.warmup.target) },
                { label: "Reached around", value: `day ${domain.warmup.daysToTarget}` },
              ]}
            />
            {domain.warmup.note ? (
              <Notice tone="neutral" icon={Info}>
                {domain.warmup.note}
              </Notice>
            ) : null}
            {manages ? (
              <div>
                <Button variant="outline" onClick={() => setConfirmStop(true)}>
                  Stop the warm-up
                </Button>
              </div>
            ) : null}
          </>
        ) : !manages ? (
          <p className="prose-body text-sm text-muted">
            Off. A fixed limit of {formatCount(domain.dailyCap)} messages a day applies. An administrator can start a warm-up.
          </p>
        ) : (
          <form
            noValidate
            className="flex max-w-md flex-col gap-4"
            onSubmit={async (event) => {
              event.preventDefault();
              const n = Number(target);
              const problem = Number.isInteger(n) && n >= 100 && n <= 1_000_000 ? undefined : "Enter a whole number from 100 to 1,000,000.";
              setTargetError(problem);
              if (problem) return;
              const result = await start.run(domain.id, n);
              if (result.ok) {
                toast("The warm-up has started.");
                onChange(result.value);
              }
            }}
          >
            <TextField
              label="Messages a day to grow to"
              value={target}
              onChange={setTarget}
              inputMode="numeric"
              error={targetError ?? start.error?.fields.target}
              hint="Day 1 allows 50 messages. The limit rises only after healthy days and steps back after a bad one."
            />
            <FormError error={start.error} known={["target"]} />
            <div>
              <Button type="submit" busy={start.busy}>
                Start the warm-up
              </Button>
            </div>
          </form>
        )}
        {domain.slowdowns.length > 0 ? (
          <Notice tone="warn" icon={CircleAlert} title="Some providers are being sent to more slowly">
            <ul className="mt-1 flex flex-col gap-1">
              {domain.slowdowns.map((s) => (
                <li key={s.provider}>
                  {s.reason} Until {formatDate(s.until)}.
                </li>
              ))}
            </ul>
          </Notice>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirmStop}
        onClose={() => setConfirmStop(false)}
        title="Stop the warm-up?"
        confirmLabel="Stop the warm-up"
        onConfirm={async () => {
          const result = await stop.run(domain.id);
          if (!result.ok) throw result.error;
          onChange(result.value);
          toast("The warm-up was stopped.");
        }}
      >
        The fixed daily limit of <strong>{formatCount(domain.dailyCap)}</strong> messages applies again. Starting a warm-up later begins at day 1.
      </ConfirmDialog>
    </Card>
  );
}

function LimitCard({ domain, onChange }: { domain: SendingDomain; onChange: (d: SendingDomain) => void }) {
  const toast = useToast();
  const [cap, setCap] = useState(String(domain.dailyCap));
  const [capError, setCapError] = useState<string | undefined>();
  const save = useAction(api.campaigns.sendingDomains.update);
  return (
    <Card>
      <CardHeader
        title="Daily limit"
        description={
          domain.warmup.enabled
            ? "While the warm-up runs, its schedule sets the limit. This one applies when it is off."
            : "The most campaign messages this domain sends in a day (midnight to midnight, UTC). Sending stops at the limit and carries on the next day."
        }
      />
      <form
        noValidate
        className="flex max-w-md flex-col gap-4 p-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const n = Number(cap);
          const problem = Number.isInteger(n) && n >= 1 && n <= 1_000_000 ? undefined : "Enter a whole number from 1 to 1,000,000.";
          setCapError(problem);
          if (problem) return;
          const result = await save.run(domain.id, { dailyCap: n });
          if (result.ok) {
            toast("The daily limit was saved.");
            onChange(result.value);
          }
        }}
      >
        <TextField label="Messages a day" value={cap} onChange={setCap} inputMode="numeric" error={capError ?? save.error?.fields.dailyCap} />
        <FormError error={save.error} known={["dailyCap"]} />
        <div>
          <Button type="submit" variant="outline" busy={save.busy}>
            Save limit
          </Button>
        </div>
      </form>
    </Card>
  );
}

function HealthCard({ domainId }: { domainId: string }) {
  const health = useQuery(`sending-domain-health:${domainId}`, () => api.campaigns.sendingDomains.health(domainId, 14));
  return (
    <Card>
      <CardHeader title="Health, last 14 days" description="Delivered, delayed and bounced come from the reports receiving servers send back, so recent days fill in over a few hours." />
      {health.error ? (
        <div className="p-5">
          <FormError error={health.error} />
        </div>
      ) : !health.data ? (
        <p className="p-5 text-sm text-muted">Loading…</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Messages per day</caption>
            <thead>
              <tr className="border-b border-line">
                {["Day", "Sent", "Delivered", "Delayed", "Bounced", "Spam reports"].map((h) => (
                  <th key={h} scope="col" className="label whitespace-nowrap px-5 py-3 text-[0.6875rem] text-muted">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {health.data.days.map((d) => (
                <tr key={d.day} title={Object.entries(d.providers).map(([p, c]) => `${PROVIDER_NAME[p] ?? p}: ${c?.sent ?? 0} sent`).join(", ")}>
                  <td className="whitespace-nowrap px-5 py-2.5">{formatDate(d.day)}</td>
                  <td className="px-5 py-2.5 tabular-nums">
                    {formatCount(d.sent)}
                    {d.cap !== null ? <span className="text-muted"> / {formatCount(d.cap)}</span> : null}
                  </td>
                  <td className="px-5 py-2.5 tabular-nums">{formatCount(d.delivered)}</td>
                  <td className="px-5 py-2.5 tabular-nums">{formatCount(d.deferred)}</td>
                  <td className={`px-5 py-2.5 tabular-nums ${d.sent >= 20 && d.bounced / d.sent > 0.02 ? "font-semibold text-danger" : ""}`}>
                    {formatCount(d.bounced)} <span className="text-muted">({rate(d.bounced, d.sent)})</span>
                  </td>
                  <td className={`px-5 py-2.5 tabular-nums ${d.sent >= 20 && d.complained / d.sent > 0.003 ? "font-semibold text-danger" : ""}`}>
                    {formatCount(d.complained)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function SendingDomainDetail({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const query = useQuery(`sending-domain:${id}`, () => api.campaigns.sendingDomains.get(id));
  const [current, setCurrent] = useState<SendingDomain | null>(null);
  const check = useAction(api.campaigns.sendingDomains.check);
  const [deleting, setDeleting] = useState(false);
  const back = { href: "/campaigns/sending-domains", label: "Sending domains" };
  // Deleting, warm-up and the daily limit are for administrators.
  const manages = can(useMe().roles, "campaigns.manage");

  return (
    <DetailView query={query} title="Sending domain" icon={Rocket} back={back}>
      {(loaded) => {
        const domain = current && current.id === loaded.id ? current : loaded;
        const update = (d: SendingDomain) => setCurrent(d);
        const wrong = domain.dnsRecords.filter((r) => r.status !== "ok" || r.lookupFailed);
        return (
          <>
            <PageHeader
              icon={Rocket}
              tone="sun"
              title={domain.name}
              back={back}
              badge={<StatusBadge domain={domain} />}
              description={`Added ${formatDate(domain.createdAt)}. Sent today: ${formatCount(domain.sentToday)} of ${formatCount(domain.todayCap)}.`}
              actions={
                manages ? (
                  <Button variant="danger-outline" icon={Trash2} onClick={() => setDeleting(true)}>
                    Delete
                  </Button>
                ) : undefined
              }
            />
            <div className="flex flex-col gap-6">
              <Card>
                <CardHeader
                  title="DNS records"
                  description="Add these where you manage your domain's DNS. The MX record brings bounce reports back to this server, which is how Rexo knows an address no longer works."
                  actions={
                    <Button
                      variant="outline"
                      icon={RotateCw}
                      busy={check.busy}
                      onClick={async () => {
                        const result = await check.run(domain.id);
                        if (result.ok) {
                          update(result.value);
                          toast(result.value.status === "verified" ? `${domain.name} is ready to send.` : "Checked. Some records still need attention.");
                        }
                      }}
                    >
                      Check now
                    </Button>
                  }
                />
                <div className="flex flex-col gap-4 p-5">
                  <FormError error={check.error} />
                  {domain.dnsCheckedAt === null ? (
                    <Notice tone="neutral" icon={Info} title="Not checked yet">
                      Publish the DKIM record below, plus MX, SPF and DMARC records, then press Check now.
                      {domain.dkimRecord ? (
                        <span className="mt-2 block break-all font-mono text-[0.8125rem]">
                          {domain.dkimRecord.name} TXT {domain.dkimRecord.value}
                        </span>
                      ) : null}
                    </Notice>
                  ) : wrong.length === 0 ? (
                    <Notice tone="pass" icon={CircleCheck} title="All records are correct">
                      Last checked {relativeTime(domain.dnsCheckedAt)}.
                    </Notice>
                  ) : (
                    <Notice tone="warn" icon={CircleAlert} title={`${wrong.length} record${wrong.length === 1 ? "" : "s"} need attention: ${wrong.map((r) => r.type).join(", ")}`}>
                      Campaigns and the warm-up cannot start until every record passes. Last checked {relativeTime(domain.dnsCheckedAt)}.
                    </Notice>
                  )}
                  <ul className="flex flex-col gap-4">
                    {domain.dnsRecords.map((record) => (
                      <DnsRecordCard key={record.type} record={record} />
                    ))}
                  </ul>
                </div>
              </Card>
              <SendThroughCard
                domainId={domain.id}
                domainName={domain.name}
                manages={manages}
                onSaved={async () => {
                  // The DNS check is run again for the new route; show its result.
                  update(await api.campaigns.sendingDomains.get(domain.id));
                }}
              />
              <WarmupCard key={`w-${domain.warmup.enabled}`} domain={domain} onChange={update} manages={manages} />
              {manages ? <LimitCard domain={domain} onChange={update} /> : null}
              <HealthCard domainId={domain.id} />
            </div>
            <ConfirmDialog
              open={deleting}
              onClose={() => setDeleting(false)}
              title={`Delete ${domain.name}?`}
              confirmLabel="Delete sending domain"
              typeToConfirm={domain.name}
              onConfirm={async () => {
                await api.campaigns.sendingDomains.remove(domain.id);
                toast(`${domain.name} was deleted.`);
                router.push("/campaigns/sending-domains");
              }}
            >
              Its DKIM key and its sent campaigns and reports are deleted. Bounce reports for mail it already sent will no longer be read.
            </ConfirmDialog>
          </>
        );
      }}
    </DetailView>
  );
}

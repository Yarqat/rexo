"use client";

import { useRouter } from "next/navigation";
import { Ban, CalendarClock, CircleAlert, Eye, Info, Megaphone, Pause, Play, Plus, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Campaign, CampaignInput, CampaignPreview, CampaignStatus, Recipient, RecipientFilter } from "@/lib/api/campaigns-types";
import { formatCount, formatDateTime, plural } from "@/lib/format";
import { useAction, useInterval, useListControls, useQuery } from "@/lib/hooks";
import { checkLocalPart, collect, parseAddressList } from "@/lib/validate";
import { ConfirmDialog } from "../dialog";
import { useScope } from "../shell";
import { DetailView, EmptyState, QueryView } from "../states";
import { FilterSelect, ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, FormError, LinkButton, Notice, PageHeader, SelectField, Switch, TextAreaField, TextField } from "../ui";
import { CampaignStatusBadge, PROVIDER_NAME, Stats, rate, useCampaignOptions, useOrgChoice } from "./common";
import { MERGE_HELP } from "./misc";

// --- list of campaigns -------------------------------------------------------

const STATUS_FILTER: { value: string; label: string }[] = [
  { value: "", label: "Any status" },
  { value: "draft", label: "Drafts" },
  { value: "scheduled", label: "Scheduled" },
  { value: "sending", label: "Sending" },
  { value: "paused", label: "Paused" },
  { value: "sent", label: "Sent" },
  { value: "cancelled", label: "Cancelled" },
];

export function CampaignsPanel() {
  const { organizationId } = useScope();
  const controls = useListControls();
  const [status, setStatus] = useState("");
  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    organizationId: organizationId || undefined,
    status: (status || undefined) as CampaignStatus | undefined,
  };
  const list = useQuery(`campaigns:${JSON.stringify(params)}`, () => api.campaigns.campaigns.list(params));

  const columns: Column<Campaign>[] = [
    {
      id: "name",
      header: "Campaign",
      cell: (c) => (
        <div className="min-w-0">
          <LinkButton href={`/campaigns/mailings/${c.id}`} variant="ghost" size="sm" className="-ml-3.5 max-w-[60vw] truncate">
            {c.name}
          </LinkButton>
          <p className="max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{c.subject || "No subject yet"}</p>
        </div>
      ),
    },
    { id: "status", header: "Status", cell: (c) => <CampaignStatusBadge status={c.status} /> },
    { id: "list", header: "List", hideBelow: "md", cell: (c) => c.listName },
    {
      id: "sent",
      header: "Sent",
      hideBelow: "sm",
      cell: (c) => (c.status === "draft" ? "—" : `${formatCount(c.sent)} of ${formatCount(c.totalRecipients)}`),
    },
    {
      id: "when",
      header: "When",
      hideBelow: "lg",
      cell: (c) => formatDateTime(c.finishedAt ?? c.startedAt ?? c.scheduledAt ?? c.createdAt),
    },
  ];

  return (
    <>
      <PageHeader
        icon={Megaphone}
        tone="brand"
        title="Campaigns"
        description="Newsletters and announcements to the people on your lists, sent at a pace mail providers accept."
        actions={
          <LinkButton href="/campaigns/mailings/new" icon={Plus}>
            New campaign
          </LinkButton>
        }
      />
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(c) => c.id}
        caption="Campaigns"
        searchLabel="Search campaigns"
        filtered={Boolean(status)}
        filters={
          <FilterSelect
            label="Status"
            value={status}
            onChange={(v) => {
              setStatus(v);
              controls.setPage(1);
            }}
            options={STATUS_FILTER}
          />
        }
        empty={
          <EmptyState icon={Megaphone} title="No campaigns yet" action={<LinkButton href="/campaigns/mailings/new" icon={Plus}>Write a campaign</LinkButton>}>
            You need a sending domain with correct DNS records and a list of people who agreed to hear from you. Then write the message, send
            yourself a test, and send it.
          </EmptyState>
        }
      />
    </>
  );
}

// --- compose -----------------------------------------------------------------

type ComposeField = "name" | "listId" | "sendingDomainId" | "fromLocalPart" | "organizationId";

function CampaignFields({
  value,
  onChange,
  organizationId,
  errors,
  creating,
}: {
  value: CampaignInput;
  onChange: (value: CampaignInput) => void;
  organizationId: string;
  errors: Partial<Record<string, string>>;
  creating: boolean;
}) {
  const { lists, domains } = useCampaignOptions(organizationId);
  const templates = useQuery(creating ? `template-options:${organizationId}` : null, () =>
    api.campaigns.templates.list({ pageSize: 100, ...(organizationId ? { organizationId } : {}) }),
  );
  const set = (patch: CampaignInput) => onChange({ ...value, ...patch });
  const domain = domains.data?.items.find((d) => d.id === value.sendingDomainId);
  return (
    <>
      <TextField label="Name" value={value.name ?? ""} onChange={(name) => set({ name })} error={errors.name} hint="For you only; recipients do not see it." />
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectField
          label="List"
          value={value.listId ?? ""}
          onChange={(listId) => {
            const list = lists.data?.items.find((l) => l.id === listId);
            set({
              listId,
              ...(list && !value.sendingDomainId && list.sendingDomainId ? { sendingDomainId: list.sendingDomainId } : {}),
              ...(list && !value.fromName ? { fromName: list.fromName } : {}),
            });
          }}
          placeholder="Choose a list"
          options={(lists.data?.items ?? []).map((l) => ({ value: l.id, label: `${l.name} (${formatCount(l.counts.subscribed)})` }))}
          error={errors.listId}
        />
        <SelectField
          label="Sending domain"
          value={value.sendingDomainId ?? ""}
          onChange={(sendingDomainId) => set({ sendingDomainId })}
          placeholder="Choose a sending domain"
          options={(domains.data?.items ?? []).map((d) => ({ value: d.id, label: `${d.name}${d.status === "verified" ? "" : " (DNS not ready)"}` }))}
          error={errors.sendingDomainId}
        />
      </div>
      {creating && (templates.data?.items.length ?? 0) > 0 ? (
        <SelectField
          label="Start from a template"
          value={value.templateId ?? ""}
          onChange={(templateId) => {
            const t = templates.data?.items.find((x) => x.id === templateId);
            set({ templateId: templateId || undefined, ...(t ? { subject: t.subject, html: t.html, text: t.text } : {}) });
          }}
          placeholder="No template"
          options={(templates.data?.items ?? []).map((t) => ({ value: t.id, label: t.name }))}
        />
      ) : null}
      <TextField label="Subject" value={value.subject ?? ""} onChange={(subject) => set({ subject })} error={errors.subject} placeholder="News from {{ list_name }}" />
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField label="Sender name" optional value={value.fromName ?? ""} onChange={(fromName) => set({ fromName })} error={errors.fromName} />
        <TextField
          label="Sender address"
          value={value.fromLocalPart ?? ""}
          onChange={(fromLocalPart) => set({ fromLocalPart })}
          suffix={domain ? `@${domain.name}` : "@ sending domain"}
          autoCapitalize="none"
          spellCheck={false}
          error={errors.fromLocalPart}
        />
      </div>
      <TextField
        label="Replies go to"
        optional
        type="email"
        value={value.replyTo ?? ""}
        onChange={(replyTo) => set({ replyTo })}
        error={errors.replyTo}
        hint="An address you read, such as hello@ on your main domain. Replies to the sender address are not kept."
      />
      <TextAreaField label="Message (HTML)" rows={12} value={value.html ?? ""} onChange={(html) => set({ html })} error={errors.html} hint={MERGE_HELP} />
      <TextAreaField
        label="Plain-text version"
        rows={5}
        value={value.text ?? ""}
        onChange={(text) => set({ text })}
        error={errors.text}
        hint="Leave empty to have it made from the HTML. Some people read mail as plain text."
      />
      <Switch
        label="Count link clicks"
        description="Links go through this server first so clicks can be counted. Off by default."
        checked={Boolean(value.trackClicks)}
        onChange={(trackClicks) => set({ trackClicks })}
      />
      <Switch
        label="Estimate opens"
        description="Adds a tiny image to the message. Many mail apps block it or load it on their own, so the figure is only an estimate. Off by default."
        checked={Boolean(value.trackOpens)}
        onChange={(trackOpens) => set({ trackOpens })}
      />
      <Switch
        label="Leave out risky addresses"
        description="Addresses an address check marked as risky (for example catch-all domains). Bad ones are always left out."
        checked={Boolean(value.skipRisky)}
        onChange={(skipRisky) => set({ skipRisky })}
      />
    </>
  );
}

function checkCampaign(value: CampaignInput, orgMissing: boolean): Partial<Record<ComposeField, string>> {
  return collect<ComposeField>({
    name: value.name?.trim() ? null : "Give the campaign a name.",
    listId: value.listId ? null : "Choose the list to send to.",
    sendingDomainId: value.sendingDomainId ? null : "Choose the sending domain.",
    fromLocalPart: checkLocalPart(value.fromLocalPart ?? ""),
    organizationId: orgMissing ? "Choose the organisation." : null,
  }).errors;
}

const KNOWN_FIELDS = ["name", "listId", "sendingDomainId", "templateId", "subject", "fromName", "fromLocalPart", "replyTo", "html", "text"];

export function NewCampaign() {
  const router = useRouter();
  const toast = useToast();
  const org = useOrgChoice();
  const [value, setValue] = useState<CampaignInput>({ name: "", fromLocalPart: "news", html: "<p>Hello {{ first_name | there }},</p>\n<p></p>" });
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const create = useAction(api.campaigns.campaigns.create);
  const back = { href: "/campaigns/mailings", label: "Campaigns" };
  return (
    <>
      <PageHeader icon={Megaphone} title="New campaign" back={back} description="Saved as a draft. You can preview it and send yourself a test before anyone else gets it." />
      <Card>
        <form
          noValidate
          className="flex max-w-3xl flex-col gap-5 p-5"
          onSubmit={async (event) => {
            event.preventDefault();
            const found = checkCampaign(value, org.missing);
            setErrors(found);
            if (Object.values(found).some(Boolean)) return;
            const result = await create.run({ ...value, organizationId: org.organizationId || undefined });
            if (result.ok) {
              toast("The draft was saved.");
              router.push(`/campaigns/mailings/${result.value.id}`);
            }
          }}
        >
          {org.picker}
          {org.organizationId ? (
            <CampaignFields value={value} onChange={setValue} organizationId={org.organizationId} errors={{ ...create.error?.fields, ...errors }} creating />
          ) : null}
          <FormError error={create.error} known={KNOWN_FIELDS} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={create.busy}>
              Save draft
            </Button>
            <LinkButton href="/campaigns/mailings" variant="ghost">
              Cancel
            </LinkButton>
          </div>
        </form>
      </Card>
    </>
  );
}

// --- one campaign --------------------------------------------------------------

function EditCard({ campaign, onSaved }: { campaign: Campaign; onSaved: () => void }) {
  const toast = useToast();
  const [value, setValue] = useState<CampaignInput>({
    name: campaign.name,
    listId: campaign.listId,
    sendingDomainId: campaign.sendingDomainId,
    subject: campaign.subject,
    fromName: campaign.fromName,
    fromLocalPart: campaign.fromLocalPart,
    replyTo: campaign.replyTo,
    html: campaign.html,
    text: campaign.text,
    trackOpens: campaign.trackOpens,
    trackClicks: campaign.trackClicks,
    skipRisky: campaign.skipRisky,
  });
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const save = useAction(api.campaigns.campaigns.update);
  return (
    <Card>
      <CardHeader title="Message" />
      <form
        noValidate
        className="flex max-w-3xl flex-col gap-5 p-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const found = checkCampaign(value, false);
          setErrors(found);
          if (Object.values(found).some(Boolean)) return;
          const result = await save.run(campaign.id, value);
          if (result.ok) {
            toast("The campaign was saved.");
            onSaved();
          }
        }}
      >
        <CampaignFields value={value} onChange={setValue} organizationId={campaign.organizationId} errors={{ ...save.error?.fields, ...errors }} creating={false} />
        <FormError error={save.error} known={KNOWN_FIELDS} />
        <div>
          <Button type="submit" busy={save.busy}>
            Save changes
          </Button>
        </div>
      </form>
    </Card>
  );
}

function PreviewCard({ campaign }: { campaign: Campaign }) {
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const load = useAction(api.campaigns.campaigns.preview);
  return (
    <Card>
      <CardHeader
        title="Preview"
        description="As the first person on the list will see it, with their merge fields filled in. Save your changes first."
        actions={
          <Button
            variant="outline"
            icon={Eye}
            busy={load.busy}
            onClick={async () => {
              const result = await load.run(campaign.id);
              if (result.ok) setPreview(result.value);
            }}
          >
            {preview ? "Refresh preview" : "Show preview"}
          </Button>
        }
      />
      <div className="flex flex-col gap-4 p-5">
        <FormError error={load.error} />
        {preview ? (
          <>
            <p className="text-sm">
              <span className="text-muted">Subject:</span> <strong>{preview.subject || "(no subject)"}</strong>
            </p>
            <p className="text-sm text-muted">It would go to {plural(preview.recipients, "person", "people")} if sent now.</p>
            {preview.unknownTags.length > 0 ? (
              <Notice tone="warn" icon={CircleAlert} title="Some merge fields have no data on this list">
                {preview.unknownTags.map((t) => `{{ ${t} }}`).join(", ")} will come out empty unless you give a default, like {"{{ company | your company }}"}.
              </Notice>
            ) : null}
            {/* sandbox="" runs no scripts and loads nothing from the message into the panel. */}
            <iframe title="Message preview" sandbox="" srcDoc={preview.html} className="h-[28rem] w-full rounded-xl border border-line bg-white" />
            <details>
              <summary className="cursor-pointer text-sm font-semibold">Plain-text version</summary>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-xl border border-line p-4 text-[0.8125rem]">{preview.text}</pre>
            </details>
          </>
        ) : null}
      </div>
    </Card>
  );
}

function SendCard({ campaign, onChanged }: { campaign: Campaign; onChanged: () => void }) {
  const toast = useToast();
  const [to, setTo] = useState("");
  const [toError, setToError] = useState<string | undefined>();
  const [at, setAt] = useState("");
  const [atError, setAtError] = useState<string | undefined>();
  const [confirmSend, setConfirmSend] = useState(false);
  const test = useAction(api.campaigns.campaigns.test);
  const schedule = useAction(api.campaigns.campaigns.schedule);
  const [testResult, setTestResult] = useState<string | null>(null);

  return (
    <Card>
      <CardHeader title="Test and send" />
      <div className="flex flex-col gap-6 p-5">
        <form
          noValidate
          className="flex max-w-xl flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const addresses = parseAddressList(to);
            const problem = addresses.length === 0 ? "Enter at least one address." : addresses.length > 5 ? "Send to at most five addresses at once." : undefined;
            setToError(problem);
            if (problem) return;
            const result = await test.run(campaign.id, addresses);
            if (result.ok) {
              const r = result.value;
              setTestResult(
                [r.sent.length ? `Sent to ${r.sent.join(", ")}.` : "", ...r.failed.map((f) => `${f.to}: ${f.message}`)].filter(Boolean).join(" "),
              );
              if (r.sent.length) toast("Test sent. Check the inbox and the spam folder.");
            }
          }}
        >
          <TextField
            label="Send a test to"
            value={to}
            onChange={setTo}
            placeholder="you@example.com"
            autoCapitalize="none"
            spellCheck={false}
            error={toError ?? test.error?.fields.to}
            hint="Up to five addresses, separated by commas. The subject starts with [Test]."
          />
          <FormError error={test.error} known={["to"]} />
          {testResult ? <p className="text-sm">{testResult}</p> : null}
          <div>
            <Button type="submit" variant="outline" icon={Send} busy={test.busy}>
              Send test
            </Button>
          </div>
        </form>

        <div className="flex flex-col gap-3 border-t border-line pt-5">
          {campaign.status === "scheduled" && campaign.scheduledAt ? (
            <Notice tone="sky" icon={CalendarClock} title={`Scheduled for ${formatDateTime(campaign.scheduledAt)}`}>
              Choose another time below to move it, or cancel it.
            </Notice>
          ) : null}
          <FormError error={schedule.error} />
          <div className="flex flex-wrap items-end gap-3">
            <Button icon={Send} onClick={() => setConfirmSend(true)}>
              Send now
            </Button>
            <div className="flex flex-wrap items-end gap-2">
              <TextField label="Or send at" type="datetime-local" value={at} onChange={setAt} error={atError} className="w-auto" />
              <Button
                variant="outline"
                icon={CalendarClock}
                busy={schedule.busy}
                onClick={async () => {
                  const when = at ? new Date(at) : null;
                  const problem = !when || Number.isNaN(when.getTime()) ? "Choose a date and time." : when.getTime() < Date.now() ? "Choose a time in the future." : undefined;
                  setAtError(problem);
                  if (problem || !when) return;
                  const result = await schedule.run(campaign.id, when.toISOString());
                  if (result.ok) {
                    toast(`Scheduled for ${formatDateTime(result.value.scheduledAt)}.`);
                    onChanged();
                  }
                }}
              >
                Schedule
              </Button>
            </div>
          </div>
          <p className="text-sm text-muted">
            Sending is paced: it never goes past the sending domain&apos;s daily limit, and Gmail, Outlook and Yahoo each get their own rate.
            A campaign pauses by itself if bounces or spam reports pass safe levels.
          </p>
        </div>
      </div>
      <ConfirmDialog
        open={confirmSend}
        onClose={() => setConfirmSend(false)}
        title="Send this campaign now?"
        confirmLabel="Send now"
        danger={false}
        onConfirm={async () => {
          const result = await schedule.run(campaign.id);
          if (!result.ok) throw result.error;
          toast("Sending has started.");
          onChanged();
        }}
      >
        <strong>{campaign.subject || campaign.name}</strong> goes to everyone subscribed to <strong>{campaign.listName}</strong>, except suppressed
        addresses and addresses checked as bad. This cannot be undone, but it can be paused or cancelled while it is sending.
      </ConfirmDialog>
    </Card>
  );
}

const RECIPIENT_FILTER: { value: string; label: string }[] = [
  { value: "", label: "Everyone" },
  { value: "queued", label: "Not sent yet" },
  { value: "sent", label: "Sent" },
  { value: "delivered", label: "Delivered" },
  { value: "deferred", label: "Delayed" },
  { value: "bounced", label: "Bounced" },
  { value: "complained", label: "Reported spam" },
  { value: "unsubscribed", label: "Unsubscribed" },
  { value: "failed", label: "Failed" },
  { value: "skipped", label: "Left out" },
];

function recipientState(r: Recipient): { label: string; tone: "neutral" | "pass" | "warn" | "danger" | "sky" } {
  if (r.complainedAt) return { label: "Reported spam", tone: "danger" };
  if (r.delivery === "bounced") return { label: r.bounceType === "hard" ? "Bounced (address does not exist)" : "Bounced (temporary)", tone: "warn" };
  if (r.delivery === "delivered") return { label: "Delivered", tone: "pass" };
  if (r.delivery === "deferred") return { label: "Delayed", tone: "sky" };
  if (r.status === "sent") return { label: "Sent", tone: "neutral" };
  if (r.status === "failed") return { label: "Failed", tone: "danger" };
  if (r.status === "skipped") return { label: "Left out", tone: "neutral" };
  return { label: "Not sent yet", tone: "neutral" };
}

function ReportCard({ campaign }: { campaign: Campaign }) {
  const live = campaign.status === "sending" || campaign.status === "scheduled";
  const report = useQuery(`campaign-report:${campaign.id}`, () => api.campaigns.campaigns.report(campaign.id));
  const controls = useListControls();
  const [filter, setFilter] = useState("");
  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined, status: (filter || undefined) as RecipientFilter | undefined };
  const recipients = useQuery(`campaign-recipients:${campaign.id}:${JSON.stringify(params)}`, () => api.campaigns.campaigns.recipients(campaign.id, params));
  useInterval(
    () => {
      report.reload();
      recipients.reload();
    },
    10_000,
    live,
  );

  const columns: Column<Recipient>[] = [
    { id: "email", header: "Recipient", cell: (r) => <span className="block max-w-[60vw] truncate sm:max-w-xs">{r.email}</span> },
    {
      id: "state",
      header: "Status",
      cell: (r) => {
        const s = recipientState(r);
        return (
          <span title={r.detail || undefined}>
            <Badge tone={s.tone}>{s.label}</Badge>
          </span>
        );
      },
    },
    { id: "provider", header: "Provider", hideBelow: "md", cell: (r) => (r.status === "queued" ? "—" : (PROVIDER_NAME[r.provider] ?? r.provider)) },
    { id: "sent", header: "Sent", hideBelow: "lg", cell: (r) => formatDateTime(r.sentAt) },
  ];

  return (
    <>
      <Card>
        <CardHeader
          title="Report"
          description="Delivered, delayed and bounced come from the reports receiving servers send back. Some never report a delivery, so delivered can stay below sent."
        />
        <div className="flex flex-col gap-5 p-5">
          <QueryView query={report} compact>
            {(r) => (
              <>
                <Stats
                  items={[
                    { label: "Recipients", value: formatCount(r.recipients) },
                    { label: "Sent", value: formatCount(r.sent), hint: r.queued ? `${formatCount(r.queued)} still to send` : undefined },
                    { label: "Delivered", value: formatCount(r.delivered), hint: rate(r.delivered, r.sent) },
                    { label: "Bounced", value: formatCount(r.bounced), hint: `${rate(r.bounced, r.sent)} (${formatCount(r.hardBounced)} permanent)` },
                    { label: "Spam reports", value: formatCount(r.complained), hint: rate(r.complained, r.sent) },
                    { label: "Unsubscribed", value: formatCount(r.unsubscribed), hint: rate(r.unsubscribed, r.sent) },
                    ...(r.opens ? [{ label: "Opened (estimate)", value: formatCount(r.opens.unique), hint: `${rate(r.opens.unique, r.sent)}, an estimate only` }] : []),
                    ...(r.clicks ? [{ label: "Clicked", value: formatCount(r.clicks.unique), hint: `${formatCount(r.clicks.total)} clicks in all` }] : []),
                    ...(r.failed ? [{ label: "Failed", value: formatCount(r.failed) }] : []),
                    ...(r.skipped ? [{ label: "Left out", value: formatCount(r.skipped), hint: "Unsubscribed or suppressed after the start, or cancelled" }] : []),
                  ]}
                />
                {r.opens === null && r.clicks === null ? (
                  <p className="text-sm text-muted">Opens and clicks are not counted for this campaign.</p>
                ) : null}
                <div className="overflow-x-auto rounded-xl border border-line">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Results by mailbox provider</caption>
                    <thead>
                      <tr className="border-b border-line">
                        {["Provider", "Sent", "Delivered", "Delayed", "Bounced", "Spam reports"].map((h) => (
                          <th key={h} scope="col" className="label px-4 py-2.5 text-[0.6875rem] text-muted">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {r.byProvider.map((p) => (
                        <tr key={p.provider}>
                          <td className="px-4 py-2">{PROVIDER_NAME[p.provider] ?? p.provider}</td>
                          <td className="px-4 py-2 tabular-nums">{formatCount(p.sent)}</td>
                          <td className="px-4 py-2 tabular-nums">{formatCount(p.delivered)}</td>
                          <td className="px-4 py-2 tabular-nums">{formatCount(p.deferred)}</td>
                          <td className="px-4 py-2 tabular-nums">{formatCount(p.bounced)}</td>
                          <td className="px-4 py-2 tabular-nums">{formatCount(p.complained)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {r.clicks && r.clicks.links.length > 0 ? (
                  <div>
                    <h3 className="heading text-sm">Links</h3>
                    <ul className="mt-2 flex flex-col gap-1 text-sm">
                      {r.clicks.links.map((l) => (
                        <li key={l.url} className="flex justify-between gap-4">
                          <span className="min-w-0 truncate">{l.url}</span>
                          <span className="shrink-0 tabular-nums">{plural(l.clicks, "click")}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </>
            )}
          </QueryView>
        </div>
      </Card>
      <ListCard
        query={recipients}
        controls={controls}
        columns={columns}
        rowKey={(r) => r.id}
        caption="Recipients"
        searchLabel="Search recipients"
        filtered={Boolean(filter)}
        filters={
          <FilterSelect
            label="Show"
            value={filter}
            onChange={(v) => {
              setFilter(v);
              controls.setPage(1);
            }}
            options={RECIPIENT_FILTER}
          />
        }
        empty={<p className="px-5 py-10 text-center text-sm text-muted">Recipients are fixed when sending starts.</p>}
      />
    </>
  );
}

export function CampaignDetail({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const query = useQuery(`campaign:${id}`, () => api.campaigns.campaigns.get(id));
  const [confirm, setConfirm] = useState<"cancel" | "delete" | null>(null);
  const pause = useAction(api.campaigns.campaigns.pause);
  const resume = useAction(api.campaigns.campaigns.resume);
  const live = query.data?.status === "sending" || query.data?.status === "scheduled";
  useInterval(query.reload, 10_000, live);
  const back = { href: "/campaigns/mailings", label: "Campaigns" };

  return (
    <DetailView query={query} title="Campaign" icon={Megaphone} back={back}>
      {(campaign) => {
        const editable = campaign.status === "draft" || campaign.status === "scheduled";
        return (
          <>
            <PageHeader
              icon={Megaphone}
              title={campaign.name}
              back={back}
              badge={<CampaignStatusBadge status={campaign.status} />}
              description={`To ${campaign.listName}, from ${campaign.fromName ? `${campaign.fromName} <${campaign.fromAddress}>` : campaign.fromAddress}.`}
              actions={
                <div className="flex flex-wrap gap-2">
                  {campaign.status === "sending" ? (
                    <Button
                      variant="outline"
                      icon={Pause}
                      busy={pause.busy}
                      onClick={async () => {
                        const result = await pause.run(campaign.id);
                        if (result.ok) {
                          toast("The campaign is paused.");
                          query.reload();
                        }
                      }}
                    >
                      Pause
                    </Button>
                  ) : null}
                  {campaign.status === "paused" ? (
                    <Button
                      icon={Play}
                      busy={resume.busy}
                      onClick={async () => {
                        const result = await resume.run(campaign.id);
                        if (result.ok) {
                          toast("Sending has resumed.");
                          query.reload();
                        }
                      }}
                    >
                      Resume
                    </Button>
                  ) : null}
                  {["scheduled", "sending", "paused"].includes(campaign.status) ? (
                    <Button variant="danger-outline" icon={Ban} onClick={() => setConfirm("cancel")}>
                      Cancel campaign
                    </Button>
                  ) : (
                    <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirm("delete")}>
                      Delete
                    </Button>
                  )}
                </div>
              }
            />
            <div className="flex flex-col gap-6">
              <FormError error={pause.error ?? resume.error} />
              {campaign.status === "paused" && campaign.pausedReason ? (
                <Notice tone="warn" icon={CircleAlert} title="Paused">
                  {campaign.pausedReason}
                </Notice>
              ) : null}
              {campaign.status === "sending" && campaign.waitingReason ? (
                <Notice tone="neutral" icon={Info} title="Waiting">
                  {campaign.waitingReason}
                </Notice>
              ) : null}
              {editable ? (
                <>
                  <EditCard key={campaign.id} campaign={campaign} onSaved={query.reload} />
                  <PreviewCard campaign={campaign} />
                  <SendCard campaign={campaign} onChanged={query.reload} />
                </>
              ) : (
                <ReportCard campaign={campaign} />
              )}
            </div>
            <ConfirmDialog
              open={confirm !== null}
              onClose={() => setConfirm(null)}
              title={confirm === "cancel" ? "Cancel this campaign?" : "Delete this campaign?"}
              confirmLabel={confirm === "cancel" ? "Cancel campaign" : "Delete campaign"}
              onConfirm={async () => {
                if (confirm === "cancel") {
                  await api.campaigns.campaigns.cancel(campaign.id);
                  toast("The campaign was cancelled.");
                  query.reload();
                } else {
                  await api.campaigns.campaigns.remove(campaign.id);
                  toast("The campaign was deleted.");
                  router.push("/campaigns/mailings");
                }
              }}
            >
              {confirm === "cancel"
                ? "Messages not sent yet will not be sent. Messages already sent cannot be called back. The report is kept."
                : "The campaign and its report are deleted. Subscribers and the suppression list are not affected."}
            </ConfirmDialog>
          </>
        );
      }}
    </DetailView>
  );
}

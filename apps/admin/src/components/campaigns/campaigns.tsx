"use client";

import { useRouter } from "next/navigation";
import { Ban, CircleAlert, Eye, Info, Megaphone, Pause, Play, Plus, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Campaign, CampaignInput, CampaignPreview, CampaignStatus } from "@/lib/api/campaigns-types";
import { formatCount, formatDateTime, plural } from "@/lib/format";
import { useAction, useInterval, useListControls, useQuery } from "@/lib/hooks";
import { checkLocalPart, collect, parseAddressList } from "@/lib/validate";
import { ConfirmDialog } from "../dialog";
import { useScope } from "../shell";
import { DetailView, EmptyState } from "../states";
import { FilterSelect, ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Button, Card, CardHeader, FormError, LinkButton, Notice, PageHeader, SelectField, Switch, TextAreaField, TextField } from "../ui";
import { AbTestFields, abError } from "./ab-test";
import { CampaignStatusBadge, useCampaignOptions, useOrgChoice } from "./common";
import { MessageBodyEditor } from "./designer";
import { MERGE_HELP } from "./misc";
import { CampaignReport } from "./report/report";
import { SegmentPicker, useSegmentOptions } from "./segments";
import { CampaignEditor } from "./settings/editor";
import { SendingSummary } from "./settings/summary";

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

type ComposeField = "name" | "listId" | "sendingDomainId" | "fromLocalPart" | "organizationId" | "abTest";

/** The editor's sections (settings/editor.tsx) each show one group of these fields; the new-campaign form shows them all. */
export type FieldGroup = "recipients" | "message" | "sender" | "tracking";

export function CampaignFields({
  value,
  onChange,
  organizationId,
  errors,
  creating,
  only,
}: {
  value: CampaignInput;
  onChange: (value: CampaignInput) => void;
  organizationId: string;
  errors: Partial<Record<string, string>>;
  creating: boolean;
  only?: FieldGroup;
}) {
  const show = (group: FieldGroup) => !only || only === group;
  const { lists, domains } = useCampaignOptions(organizationId);
  const templates = useQuery(creating ? `template-options:${organizationId}` : null, () =>
    api.campaigns.templates.list({ pageSize: 100, ...(organizationId ? { organizationId } : {}) }),
  );
  const set = (patch: CampaignInput) => onChange({ ...value, ...patch });
  const domain = domains.data?.items.find((d) => d.id === value.sendingDomainId);
  const segments = useSegmentOptions(value.listId || undefined);
  const everyone = lists.data?.items.find((l) => l.id === value.listId)?.counts.subscribed;
  const recipients = value.segmentId ? segments.data?.items.find((s) => s.id === value.segmentId)?.count : everyone;
  return (
    <>
      {show("recipients") ? (
        <TextField label="Name" value={value.name ?? ""} onChange={(name) => set({ name })} error={errors.name} hint="For you only; recipients do not see it." />
      ) : null}
      <div className={only ? "contents" : "grid gap-5 sm:grid-cols-2"}>
        {show("recipients") ? (
        <SelectField
          label="List"
          value={value.listId ?? ""}
          onChange={(listId) => {
            const list = lists.data?.items.find((l) => l.id === listId);
            set({
              listId,
              ...(listId !== value.listId ? { segmentId: null } : {}),
              ...(list && !value.sendingDomainId && list.sendingDomainId ? { sendingDomainId: list.sendingDomainId } : {}),
              ...(list && !value.fromName ? { fromName: list.fromName } : {}),
            });
          }}
          placeholder="Choose a list"
          options={(lists.data?.items ?? []).map((l) => ({ value: l.id, label: `${l.name} (${formatCount(l.counts.subscribed)})` }))}
          error={errors.listId}
        />
        ) : null}
        {show("sender") ? (
        <SelectField
          label="Sending domain"
          value={value.sendingDomainId ?? ""}
          onChange={(sendingDomainId) => set({ sendingDomainId })}
          placeholder="Choose a sending domain"
          options={(domains.data?.items ?? []).map((d) => ({ value: d.id, label: `${d.name}${d.status === "verified" ? "" : " (DNS not ready)"}` }))}
          error={errors.sendingDomainId}
        />
        ) : null}
      </div>
      {show("recipients") ? (
      <SegmentPicker
        listId={value.listId || undefined}
        value={value.segmentId}
        onChange={(segmentId) => set({ segmentId })}
        segments={segments.data?.items}
        everyone={everyone}
        error={errors.segmentId}
      />
      ) : null}
      {show("message") ? (
      <>
      {creating && (templates.data?.items.length ?? 0) > 0 ? (
        <SelectField
          label="Start from a template"
          value={value.templateId ?? ""}
          onChange={(templateId) => {
            const t = templates.data?.items.find((x) => x.id === templateId);
            set({ templateId: templateId || undefined, ...(t ? { subject: t.subject, html: t.html, text: t.text, design: t.design } : {}) });
          }}
          placeholder="No template"
          options={(templates.data?.items ?? []).map((t) => ({ value: t.id, label: t.name }))}
        />
      ) : null}
      {value.abTest ? null : (
        <TextField label="Subject" value={value.subject ?? ""} onChange={(subject) => set({ subject })} error={errors.subject} placeholder="News from {{ list_name }}" />
      )}
      <AbTestFields value={value} onChange={set} recipients={recipients} error={errors.abTest} />
      </>
      ) : null}
      {show("sender") ? (
      <>
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField label="Sender name" optional value={value.fromName ?? ""} onChange={(fromName) => set({ fromName })} error={errors.fromName} />
        <TextField
          label="Sender address"
          value={value.fromLocalPart ?? ""}
          onChange={(fromLocalPart) => set({ fromLocalPart })}
          suffix={domain ? `@${domain.name}` : "@ sending domain"}
          placeholder={creating ? "Organisation default" : undefined}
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
      </>
      ) : null}
      {show("message") ? (
      <>
      <MessageBodyEditor
        value={{ html: value.html ?? "", design: value.design ?? null }}
        onChange={(body) => set({ html: body.html, design: body.design })}
        organizationId={organizationId}
        error={errors.html ?? errors.design}
        hint={MERGE_HELP}
      />
      <TextAreaField
        label="Plain-text version"
        rows={5}
        value={value.text ?? ""}
        onChange={(text) => set({ text })}
        error={errors.text}
        hint="Leave empty to have it made from the HTML. Some people read mail as plain text."
      />
      </>
      ) : null}
      {show("tracking") ? (
      <>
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
      </>
      ) : null}
      {show("recipients") ? (
      <Switch
        label="Leave out risky addresses"
        description="Addresses an address check marked as risky (for example catch-all domains). Bad ones are always left out."
        checked={Boolean(value.skipRisky)}
        onChange={(skipRisky) => set({ skipRisky })}
      />
      ) : null}
      {show("message") ? (
      <Switch
        label='Add a "View in browser" link'
        description="A small line at the top of the message opens each person's own copy on the web. Or place {{ web_version_url }} yourself. On by default."
        checked={value.webVersionLink ?? true}
        onChange={(webVersionLink) => set({ webVersionLink })}
      />
      ) : null}
    </>
  );
}

export function checkCampaign(value: CampaignInput, orgMissing: boolean): Partial<Record<ComposeField, string>> {
  return collect<ComposeField>({
    name: value.name?.trim() ? null : "Give the campaign a name.",
    listId: value.listId ? null : "Choose the list to send to.",
    sendingDomainId: value.sendingDomainId ? null : "Choose the sending domain.",
    fromLocalPart: checkLocalPart(value.fromLocalPart ?? ""),
    organizationId: orgMissing ? "Choose the organisation." : null,
    abTest: abError(value),
  }).errors;
}

export const KNOWN_FIELDS = [
  "name",
  "listId",
  "sendingDomainId",
  "templateId",
  "subject",
  "fromName",
  "fromLocalPart",
  "replyTo",
  "html",
  "text",
  "design",
  "segmentId",
  "abTest",
];

export function NewCampaign() {
  const router = useRouter();
  const toast = useToast();
  const org = useOrgChoice();
  // An empty sender address takes the organisation's default (Campaigns → Settings), or the list's.
  const [value, setValue] = useState<CampaignInput>({ name: "", fromLocalPart: "", html: "<p>Hello {{ first_name | there }},</p>\n<p></p>" });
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
            const found = checkCampaign({ ...value, fromLocalPart: value.fromLocalPart || "news" }, org.missing);
            setErrors(found);
            if (Object.values(found).some(Boolean)) return;
            const result = await create.run({ ...value, fromLocalPart: value.fromLocalPart || undefined, organizationId: org.organizationId || undefined });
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

// Editing a draft or scheduled campaign, in sections, and sending it: settings/editor.tsx.

export function PreviewCard({ campaign }: { campaign: Campaign }) {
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

/** Sending a test to up to five addresses; part of "Check and send" (settings/checks.tsx). */
export function TestSendForm({ campaign }: { campaign: Campaign }) {
  const toast = useToast();
  const [to, setTo] = useState("");
  const [toError, setToError] = useState<string | undefined>();
  const test = useAction(api.campaigns.campaigns.test);
  const [testResult, setTestResult] = useState<string | null>(null);

  return (
    <>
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
            hint={
              campaign.abTest
                ? "Up to five addresses, separated by commas. Each subject is sent, starting with [Test A], [Test B] and so on. Save your changes first."
                : "Up to five addresses, separated by commas. The subject starts with [Test]."
            }
          />
          <FormError error={test.error} known={["to"]} />
          {testResult ? <p className="text-sm">{testResult}</p> : null}
          <div>
            <Button type="submit" variant="outline" icon={Send} busy={test.busy}>
              Send test
            </Button>
          </div>
        </form>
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
              description={`To ${campaign.segmentName ? `the segment ${campaign.segmentName} of ` : ""}${campaign.listName}, from ${campaign.fromName ? `${campaign.fromName} <${campaign.fromAddress}>` : campaign.fromAddress}.`}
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
                  <CampaignEditor key={campaign.id} campaign={campaign} onChanged={query.reload} />
                </>
              ) : (
                <>
                  <SendingSummary campaign={campaign} />
                  <CampaignReport campaign={campaign} />
                </>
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

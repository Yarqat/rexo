"use client";

import { Download, ListFilter } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import type { ActivityFilter, ActivityRow, CampaignActivityOp } from "@/lib/api/analytics-types";
import type { Campaign } from "@/lib/api/campaigns-types";
import { ACTIVITY_FILTERS, ACTIVITY_OP_LABEL, SEGMENT_FROM_FILTER, STATE_INFO, segmentNameFor } from "@/lib/campaign-analytics";
import { formatCount, formatDateTime } from "@/lib/format";
import { useAction, useInterval, useListControls, useQuery } from "@/lib/hooks";
import { Dialog } from "../../dialog";
import { FilterSelect, ListCard, type Column } from "../../table";
import { useToast } from "../../toast";
import { Badge, Button, FormError, LinkButton, SelectField, TextField } from "../../ui";

const DOWNLOAD =
  "inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-line-strong bg-surface px-4 text-sm font-semibold text-ink transition-colors hover:border-ink";

const SEGMENT_CHOICES: CampaignActivityOp[] = ["not_opened", "opened", "not_clicked", "clicked", "bounced", "sent"];

/** "Create a segment from these people": the campaign's list, narrowed to what they did with this campaign. */
function SegmentDialog({ campaign, initial, onClose }: { campaign: Campaign; initial: CampaignActivityOp; onClose: () => void }) {
  const toast = useToast();
  const [activity, setActivity] = useState<CampaignActivityOp>(initial);
  const [name, setName] = useState(segmentNameFor(campaign.name, initial));
  const [named, setNamed] = useState(false);
  const save = useAction(api.analytics.segmentFromReport);
  const [created, setCreated] = useState<{ count: number } | null>(null);
  return (
    <Dialog
      open
      onClose={onClose}
      busy={save.busy}
      title="Create a segment from these people"
      description={`A segment of ${campaign.listName}. Only people still subscribed count, so unsubscribed, bounced and suppressed addresses are left out. It updates by itself: use it for a resend or a follow-up.`}
      footer={
        created ? (
          <>
            <LinkButton href={`/campaigns/lists/${campaign.listId}`} variant="outline">
              See the list&apos;s segments
            </LinkButton>
            <Button onClick={onClose}>Done</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              busy={save.busy}
              onClick={async () => {
                const result = await save.run(campaign.id, { name: name.trim(), activity });
                if (result.ok) {
                  setCreated({ count: result.value.count });
                  toast("The segment was created.");
                }
              }}
            >
              Create segment
            </Button>
          </>
        )
      }
    >
      {created ? (
        <p className="text-sm">
          <strong>{name}</strong> has {formatCount(created.count)} {created.count === 1 ? "person" : "people"} who can get campaigns right now. Choose it under
          &quot;Send to&quot; when you write the next campaign.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <SelectField
            label="People who"
            value={activity}
            onChange={(v) => {
              const op = v as CampaignActivityOp;
              setActivity(op);
              if (!named) setName(segmentNameFor(campaign.name, op));
            }}
            options={SEGMENT_CHOICES.map((op) => ({ value: op, label: `${ACTIVITY_OP_LABEL[op].charAt(0).toUpperCase()}${ACTIVITY_OP_LABEL[op].slice(1)} this campaign` }))}
            hint={activity === "not_opened" ? "Opens are an estimate: some people who read it are counted as not opening, because their mail app blocks the image." : undefined}
          />
          <TextField
            label="Segment name"
            value={name}
            onChange={(v) => {
              setName(v);
              setNamed(true);
            }}
            error={save.error?.fields.name}
          />
          <FormError error={save.error} known={["name"]} />
        </div>
      )}
    </Dialog>
  );
}

export function RecipientsCard({ campaign, live }: { campaign: Campaign; live: boolean }) {
  const controls = useListControls();
  const [filter, setFilter] = useState<"" | ActivityFilter>("");
  const [segmenting, setSegmenting] = useState<CampaignActivityOp | null>(null);
  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined, filter: filter || undefined };
  const rows = useQuery(`campaign-activity:${campaign.id}:${JSON.stringify(params)}`, () => api.analytics.recipients(campaign.id, params));
  useInterval(rows.reload, 15_000, live);
  const segmentOp = filter ? SEGMENT_FROM_FILTER[filter] : undefined;

  const columns: Column<ActivityRow>[] = [
    {
      id: "email",
      header: "Recipient",
      cell: (r) => (
        <div className="min-w-0">
          {r.subscriberId ? (
            <Link href={`/campaigns/subscribers/${r.subscriberId}`} className="block max-w-[60vw] truncate font-semibold hover:underline sm:max-w-xs">
              {r.email}
            </Link>
          ) : (
            <span className="block max-w-[60vw] truncate sm:max-w-xs" title="This person has since been deleted from the list.">
              {r.email}
            </span>
          )}
          {r.name ? <span className="block max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{r.name}</span> : null}
        </div>
      ),
    },
    {
      id: "state",
      header: "Status",
      cell: (r) => {
        const info = STATE_INFO[r.state] ?? { label: r.state, tone: "neutral" as const };
        return (
          <div className="flex flex-col items-start gap-1" title={r.detail || undefined}>
            <Badge tone={info.tone}>{info.label}</Badge>
            {r.machineOpensOnly ? <span className="text-xs text-muted">Opens look automatic</span> : null}
            {r.machineClicksOnly ? <span className="text-xs text-muted">Clicks look automatic</span> : null}
            {r.variant ? <span className="text-xs text-muted">Subject {r.variant}</span> : null}
          </div>
        );
      },
    },
    {
      id: "opens",
      header: "Opens",
      hideBelow: "sm",
      cell: (r) =>
        campaign.trackOpens ? (
          <div className="text-sm">
            <span className="tabular-nums">{formatCount(r.opens)}</span>
            {r.firstOpenAt ? (
              <span className="block text-xs text-muted">
                First {formatDateTime(r.firstOpenAt)}
                {r.lastOpenAt && r.lastOpenAt !== r.firstOpenAt ? `, last ${formatDateTime(r.lastOpenAt)}` : ""}
              </span>
            ) : null}
          </div>
        ) : (
          <span className="text-muted">Not counted</span>
        ),
    },
    {
      id: "clicks",
      header: "Clicks",
      hideBelow: "md",
      cell: (r) =>
        campaign.trackClicks ? (
          <div className="max-w-xs text-sm">
            <span className="tabular-nums">{formatCount(r.clicks)}</span>
            {r.links.length > 0 ? (
              <ul className="mt-0.5 flex flex-col text-xs text-muted">
                {r.links.slice(0, 3).map((url) => (
                  <li key={url} className="truncate" title={url}>
                    {url}
                  </li>
                ))}
                {r.links.length > 3 ? <li>and {r.links.length - 3} more</li> : null}
              </ul>
            ) : null}
          </div>
        ) : (
          <span className="text-muted">Not counted</span>
        ),
    },
    { id: "web", header: "Web views", hideBelow: "lg", align: "right", cell: (r) => <span className="tabular-nums">{formatCount(r.webViews)}</span> },
    { id: "sent", header: "Sent", hideBelow: "lg", cell: (r) => (r.sentAt ? formatDateTime(r.sentAt) : "—") },
  ];

  return (
    <section aria-labelledby={`recipients-${campaign.id}`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id={`recipients-${campaign.id}`} className="heading text-base">
            Recipients
          </h2>
          <p className="mt-1 text-sm text-muted">Everyone this campaign went to and what they did. Choose a person to see their whole history.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {segmentOp ? (
            <Button variant="outline" icon={ListFilter} onClick={() => setSegmenting(segmentOp)}>
              Create a segment from these people
            </Button>
          ) : (
            <Button variant="outline" icon={ListFilter} onClick={() => setSegmenting("not_opened")}>
              Create a segment
            </Button>
          )}
          <a className={DOWNLOAD} href={api.analytics.exportUrl(campaign.id, { filter: filter || undefined, q: controls.q || undefined })} download>
            <Download className="size-4" aria-hidden />
            Download CSV
          </a>
        </div>
      </div>
      <ListCard
        query={rows}
        controls={controls}
        columns={columns}
        rowKey={(r) => r.id}
        caption="Recipients of this campaign"
        searchLabel="Search by address"
        filtered={Boolean(filter)}
        filters={
          <FilterSelect
            label="Show"
            value={filter}
            onChange={(v) => {
              setFilter(v as "" | ActivityFilter);
              controls.setPage(1);
            }}
            options={ACTIVITY_FILTERS}
          />
        }
        empty={<p className="px-5 py-10 text-center text-sm text-muted">Recipients are fixed when sending starts.</p>}
      />
      {segmenting ? <SegmentDialog campaign={campaign} initial={segmenting} onClose={() => setSegmenting(null)} /> : null}
    </section>
  );
}

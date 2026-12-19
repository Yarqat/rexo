"use client";

import { ArrowDown, ArrowUp, ChartColumn, Info } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import type { CampaignOverview, CampaignRow } from "@/lib/api/analytics-types";
import type { CampaignStatus } from "@/lib/api/campaigns-types";
import { type CampaignSort, percent, pointLabel, sortCampaigns } from "@/lib/campaign-analytics";
import { formatCount, formatDate, plural } from "@/lib/format";
import { useQuery } from "@/lib/hooks";
import { useScope } from "../shell";
import { EmptyState, QueryView } from "../states";
import { FilterSelect } from "../table";
import { Card, CardHeader, LinkButton, Notice, PageHeader, cx } from "../ui";
import { CampaignStatusBadge } from "./common";
import { Figure, FigureGrid, LineChart, ShareBars } from "./report/charts";
import { ProviderTable } from "./report/report";

const PERIODS = [
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

function Totals({ o }: { o: CampaignOverview }) {
  const t = o.totals;
  return (
    <FigureGrid>
      <Figure label="Campaigns sent" value={formatCount(t.campaigns)} hint={`Started in the last ${o.days} days`} />
      <Figure label="Messages sent" value={formatCount(t.sent)} hint={`${percent(t.delivered, t.sent)} reported delivered`} />
      <Figure
        label="Open rate (estimate)"
        value={percent(t.opened, t.openTracked)}
        hint={
          t.openTracked
            ? `${formatCount(t.opened)} of ${formatCount(t.openTracked)} with open estimates on, automatic opens included; each campaign's report separates them`
            : "No campaign estimated opens"
        }
      />
      <Figure
        label="Click rate"
        value={percent(t.clicked, t.clickTracked)}
        hint={t.clickTracked ? `${formatCount(t.clicked)} of ${formatCount(t.clickTracked)} with click counting on` : "No campaign counted clicks"}
      />
      <Figure label="Unsubscribes" value={formatCount(t.unsubscribed)} hint={`${percent(t.unsubscribed, t.sent)} of sent`} />
      <Figure label="Bounces" value={formatCount(t.bounced)} hint={`${percent(t.bounced, t.sent)} of sent`} />
      <Figure label="Spam reports" value={formatCount(t.complained)} hint={`${percent(t.complained, t.sent)} of sent`} />
    </FigureGrid>
  );
}

function Trends({ o }: { o: CampaignOverview }) {
  const labels = o.daily.map((d) => pointLabel(d.day, "daily"));
  return (
    <div className="flex flex-col gap-8">
      <LineChart title="Messages sent per day (UTC)" labels={labels} series={[{ name: "Sent", style: "brand", values: o.daily.map((d) => d.sent) }]} />
      <LineChart
        title="What people did, per day (UTC)"
        labels={labels}
        series={[
          { name: "First opens", style: "brand", values: o.daily.map((d) => d.opened) },
          { name: "First clicks", style: "violet", values: o.daily.map((d) => d.clicked) },
          { name: "Unsubscribes", style: "pink", values: o.daily.map((d) => d.unsubscribed) },
          { name: "Bounces", style: "sun", values: o.daily.map((d) => d.bounced) },
        ]}
      />
    </div>
  );
}

function ListGrowthCards({ o }: { o: CampaignOverview }) {
  if (o.lists.length === 0) return <p className="text-sm text-muted">No lists yet.</p>;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {o.lists.map((l) => (
        <div key={l.listId} className="flex flex-col gap-3 rounded-xl border border-line p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Link href={`/campaigns/lists/${l.listId}`} className="font-semibold hover:underline">
              {l.name}
            </Link>
            <p className="text-sm text-muted">
              {plural(l.subscribed, "subscriber")} · <span className="text-ink">+{formatCount(l.joined)}</span> joined · {formatCount(l.unsubscribed)} unsubscribed
            </p>
          </div>
          <LineChart
            compact
            height={150}
            title="Joins and unsubscribes per day"
            labels={l.days.map((d) => pointLabel(d.day, "daily"))}
            series={[
              { name: "Joined", style: "mint", values: l.days.map((d) => d.joined) },
              { name: "Unsubscribed", style: "pink", values: l.days.map((d) => d.unsubscribed) },
            ]}
          />
        </div>
      ))}
    </div>
  );
}

function TopCampaigns({ o }: { o: CampaignOverview }) {
  const top = o.campaigns.filter((c) => c.trackClicks && c.clicked > 0).sort((a, b) => b.clicked - a.clicked).slice(0, 5);
  const total = top.reduce((n, c) => n + c.clicked, 0);
  return (
    <ShareBars
      rows={top.map((c) => ({ key: c.id, label: c.name, value: c.clicked, share: total ? Math.round((c.clicked / total) * 100) : 0, note: `${percent(c.clicked, c.sent)} click rate` }))}
      style="violet"
      empty="No clicks counted in this period. Turn on click counting when you write a campaign."
    />
  );
}

const COLUMNS: { key: CampaignSort; label: string; align?: "right" }[] = [
  { key: "name", label: "Campaign" },
  { key: "startedAt", label: "Sent" },
  { key: "sent", label: "Messages", align: "right" },
  { key: "openRate", label: "Open rate", align: "right" },
  { key: "clickRate", label: "Click rate", align: "right" },
  { key: "unsubscribed", label: "Unsubscribes", align: "right" },
  { key: "bounced", label: "Bounces", align: "right" },
  { key: "complained", label: "Spam reports", align: "right" },
];

function Comparison({ rows }: { rows: CampaignRow[] }) {
  const [sort, setSort] = useState<{ key: CampaignSort; direction: "asc" | "desc" }>({ key: "startedAt", direction: "desc" });
  if (rows.length === 0) return <p className="text-sm text-muted">No campaigns were sent in this period.</p>;
  const sorted = sortCampaigns(rows, sort.key, sort.direction);
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Recent campaigns compared. Choose a column heading to sort.</caption>
        <thead>
          <tr className="border-b border-line">
            {COLUMNS.map((c) => {
              const active = sort.key === c.key;
              return (
                <th key={c.key} scope="col" aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className={cx("px-4 py-2", c.align === "right" && "text-right")}>
                  <button
                    type="button"
                    className={cx("label inline-flex items-center gap-1 text-[0.6875rem] hover:text-ink", active ? "text-ink" : "text-muted")}
                    onClick={() => setSort({ key: c.key, direction: active && sort.direction === "desc" ? "asc" : "desc" })}
                  >
                    {c.label}
                    {active ? sort.direction === "asc" ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden /> : null}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {sorted.map((c) => (
            <tr key={c.id}>
              <td className="max-w-[16rem] px-4 py-2.5">
                <Link href={`/campaigns/mailings/${c.id}`} className="block truncate font-semibold hover:underline">
                  {c.name}
                </Link>
                <span className="mt-0.5 inline-block">
                  <CampaignStatusBadge status={c.status as CampaignStatus} />
                </span>
              </td>
              <td className="whitespace-nowrap px-4 py-2.5">{c.startedAt ? formatDate(c.startedAt) : "—"}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatCount(c.sent)}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{c.trackOpens ? percent(c.opened, c.sent) : <span className="text-muted">Off</span>}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{c.trackClicks ? percent(c.clicked, c.sent) : <span className="text-muted">Off</span>}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatCount(c.unsubscribed)}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatCount(c.bounced)}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatCount(c.complained)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Campaigns → Analytics: how campaigns did over the last 30 or 90 days. */
export function CampaignAnalyticsPanel() {
  const { organizationId } = useScope();
  const [days, setDays] = useState("30");
  const overview = useQuery(`campaign-overview:${organizationId}:${days}`, () =>
    api.analytics.overview({ days: Number(days), ...(organizationId ? { organizationId } : {}) }),
  );
  return (
    <>
      <PageHeader
        icon={ChartColumn}
        title="Analytics"
        description="How your campaigns did: what was sent, how people responded, how your lists grew and how each mailbox provider took your mail."
        actions={<FilterSelect label="Period" value={days} onChange={setDays} options={PERIODS} />}
      />
      <QueryView query={overview}>
        {(o) =>
          o.totals.campaigns === 0 && o.lists.length === 0 ? (
            <Card>
              <EmptyState icon={ChartColumn} title="Nothing to show yet" action={<LinkButton href="/campaigns/mailings/new">Write a campaign</LinkButton>}>
                Figures appear here once a campaign has been sent.
              </EmptyState>
            </Card>
          ) : (
            <div className="flex flex-col gap-6">
              <Totals o={o} />
              <Notice tone="sky" icon={Info}>
                Opens are estimates: many mail apps block the image that counts them, and some load it on their own. Rates only count campaigns that measured
                them. Figures cover campaigns that started in the period.
              </Notice>
              <Card>
                <CardHeader title="Trends" />
                <div className="p-5">
                  <Trends o={o} />
                </div>
              </Card>
              <div className="grid gap-6 2xl:grid-cols-2">
                <Card>
                  <CardHeader title="Top campaigns by clicks" description="People who clicked, with click counting on." />
                  <div className="p-5">
                    <TopCampaigns o={o} />
                  </div>
                </Card>
                <Card>
                  <CardHeader title="By mailbox provider" description="Messages sent in the period, by each address's domain." />
                  <div className="p-5">
                    <ProviderTable rows={o.providers} caption="Messages by mailbox provider" />
                  </div>
                </Card>
              </div>
              <Card>
                <CardHeader title="List growth" description="People joining (confirmed) and unsubscribing per day (UTC)." />
                <div className="p-5">
                  <ListGrowthCards o={o} />
                </div>
              </Card>
              <Card>
                <CardHeader title="Recent campaigns" description="Choose a column heading to sort." />
                <div className="p-5">
                  <Comparison rows={o.campaigns} />
                </div>
              </Card>
            </div>
          )
        }
      </QueryView>
    </>
  );
}

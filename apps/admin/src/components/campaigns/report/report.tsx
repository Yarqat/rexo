"use client";

import { Info, MousePointerClick } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { CampaignAnalytics, MachineReason } from "@/lib/api/analytics-types";
import type { Campaign } from "@/lib/api/campaigns-types";
import {
  CLIENT_NAME,
  OS_NAME,
  REASON_LABEL,
  REPORT_PROVIDER_NAME,
  defaultGranularity,
  percent,
  pointLabel,
  withShares,
} from "@/lib/campaign-analytics";
import { formatCount, plural } from "@/lib/format";
import { useAction, useInterval, useQuery } from "@/lib/hooks";
import { QueryView } from "../../states";
import { Button, Card, CardHeader, FormError, Notice } from "../../ui";
import { AbTestReport } from "../ab-test";
import { Tabs } from "../common";
import { Figure, FigureGrid, LineChart, ShareBars } from "./charts";
import { RecipientsCard } from "./recipients";

function Summary({ r }: { r: CampaignAnalytics }) {
  const s = r.summary;
  const bounced = s.hardBounced + s.softBounced;
  const ctor = s.opens && s.clicks ? percent(s.clicks.likelyHuman, s.opens.likelyHuman) : null;
  return (
    <FigureGrid>
      <Figure label="Sent" value={formatCount(s.sent)} hint={s.queued || s.held ? `${formatCount(s.queued + s.held)} still to send` : `of ${formatCount(s.recipients)} recipients`} />
      <Figure label="Delivered" value={formatCount(s.delivered)} hint={`${percent(s.delivered, s.sent)} of sent`} />
      {s.opens ? (
        <Figure
          label="Opened, likely people (estimate)"
          value={formatCount(s.opens.likelyHuman)}
          hint={`${percent(s.opens.likelyHuman, s.sent)} open rate · ${formatCount(s.opens.unique)} with any open, ${plural(s.opens.total, "open")} in all`}
        />
      ) : (
        <Figure label="Opened" value="–" hint="Open estimates were off" />
      )}
      {s.clicks ? (
        <Figure
          label="Clicked, likely people"
          value={formatCount(s.clicks.likelyHuman)}
          hint={`${percent(s.clicks.likelyHuman, s.sent)} click rate · ${formatCount(s.clicks.unique)} with any click, ${plural(s.clicks.total, "click")} in all`}
        />
      ) : (
        <Figure label="Clicked" value="–" hint="Click counting was off" />
      )}
      {ctor ? <Figure label="Click-to-open rate" value={ctor} hint="People who clicked, of those who opened" /> : null}
      <Figure label="Viewed in browser" value={formatCount(s.webViews.unique)} hint={plural(s.webViews.total, "view")} />
      <Figure label="Unsubscribed" value={formatCount(s.unsubscribed)} hint={`${percent(s.unsubscribed, s.sent)} of sent`} />
      <Figure label="Bounced" value={formatCount(bounced)} hint={`${formatCount(s.hardBounced)} address does not exist, ${formatCount(s.softBounced)} temporary`} />
      <Figure label="Spam reports" value={formatCount(s.complained)} hint={`${percent(s.complained, s.sent)} of sent`} />
      {s.failed ? <Figure label="Failed" value={formatCount(s.failed)} hint="The mail server refused them" /> : null}
      {s.skipped ? <Figure label="Left out" value={formatCount(s.skipped)} hint="Unsubscribed or suppressed after the start, or cancelled" /> : null}
    </FigureGrid>
  );
}

function MachineNote({ r }: { r: CampaignAnalytics }) {
  const { opens, clicks } = r.summary;
  if (!opens && !clicks) return <p className="text-sm text-muted">Opens and clicks were not counted for this campaign.</p>;
  const reasons = (byReason: Partial<Record<MachineReason, number>>) =>
    (Object.entries(byReason) as [MachineReason, number][])
      .filter(([, n]) => n > 0)
      .map(([reason, n]) => `${REASON_LABEL[reason] ?? reason}: ${formatCount(n)}`)
      .join("; ");
  return (
    <Notice tone="sky" icon={Info} title="What looks automatic is counted apart">
      <p>
        Opens are always an estimate: many mail apps block the tiny image, and some fetch it without anyone reading.{" "}
        {opens ? (
          <>
            {plural(opens.machine, "open")} looked automatic{opens.machine ? ` (${reasons(opens.machineByReason)})` : ""}.{" "}
          </>
        ) : null}
        {clicks ? (
          <>
            {plural(clicks.machine, "click")} looked automatic{clicks.machine ? ` (${reasons(clicks.machineByReason)})` : ""}.{" "}
          </>
        ) : null}
        &quot;Likely people&quot; leaves out everyone whose every open or click looked automatic. Details such as times and mail apps are kept for{" "}
        {plural(r.retentionDays, "day")}; the totals are kept as long as the campaign.
      </p>
    </Notice>
  );
}

function Activity({ r }: { r: CampaignAnalytics }) {
  const [granularity, setGranularity] = useState<"hourly" | "daily">(defaultGranularity(r.startedAt));
  const points = granularity === "hourly" ? r.hourly : r.daily;
  if (!r.startedAt) return <p className="text-sm text-muted">Nothing has been sent yet.</p>;
  const series = [
    ...(r.trackOpens ? [{ name: "Opens (likely people)", style: "brand" as const, values: points.map((p) => p.opens) }] : []),
    ...(r.trackClicks ? [{ name: "Clicks (likely people)", style: "violet" as const, values: points.map((p) => p.clicks) }] : []),
    { name: "Unsubscribes", style: "pink" as const, values: points.map((p) => p.unsubscribes) },
  ];
  return (
    <div className="flex flex-col gap-2">
      <Tabs
        tabs={["hourly", "daily"]}
        labels={{ hourly: "First 48 hours", daily: "By day" }}
        current={granularity}
        onChange={setGranularity}
        label="Time scale"
      />
      <LineChart
        title={granularity === "hourly" ? "Per hour, from the hour sending started (your time)" : "Per day (UTC)"}
        labels={points.map((p) => pointLabel(p.at, granularity))}
        series={series}
      />
    </div>
  );
}

function ClickMap({ campaign }: { campaign: Campaign }) {
  const [html, setHtml] = useState<string | null>(null);
  const load = useAction(api.analytics.clickMap);
  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button
          variant="outline"
          size="sm"
          icon={MousePointerClick}
          busy={load.busy}
          onClick={async () => {
            const result = await load.run(campaign.id);
            if (result.ok) setHtml(result.value.html);
          }}
        >
          {html ? "Refresh the click map" : "Show the click map"}
        </Button>
      </div>
      <FormError error={load.error} />
      {html ? (
        <>
          <p className="text-sm text-muted">Each link carries its share of all clicks, machines included. Merge fields are left empty.</p>
          {/* sandbox="" runs no scripts and keeps the message apart from the panel. */}
          <iframe title="Click map: the message with each link's share of clicks" sandbox="" srcDoc={html} className="h-[32rem] w-full rounded-xl border border-line bg-white" />
        </>
      ) : null}
    </div>
  );
}

function Links({ r, campaign }: { r: CampaignAnalytics; campaign: Campaign }) {
  if (!r.trackClicks) return <p className="text-sm text-muted">Click counting was off for this campaign, so links were not tracked.</p>;
  if (r.links.length === 0) return <p className="text-sm text-muted">The message has no links that could be counted.</p>;
  const total = r.links.reduce((n, l) => n + l.clicks, 0);
  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Clicks per link</caption>
          <thead>
            <tr className="border-b border-line">
              {["Link", "Share", "Clicks", "Likely people", "People who clicked"].map((h, i) => (
                <th key={h} scope="col" className={`label px-4 py-2.5 text-[0.6875rem] text-muted ${i > 0 ? "text-right" : ""}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {r.links.map((l) => (
              <tr key={l.index}>
                <td className="max-w-[16rem] px-4 py-2 sm:max-w-md">
                  <a href={l.url} target="_blank" rel="noreferrer noopener" className="block truncate hover:underline" title={l.url}>
                    {l.url}
                  </a>
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{percent(l.clicks, total)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{formatCount(l.clicks)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{formatCount(l.humanClicks)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{formatCount(l.uniqueClickers)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ClickMap campaign={campaign} />
    </div>
  );
}

function Devices({ r }: { r: CampaignAnalytics }) {
  if (!r.trackOpens && !r.trackClicks) return <p className="text-sm text-muted">Mail apps are worked out from opens and clicks, which were not counted.</p>;
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="flex flex-col gap-3">
        <h3 className="heading text-sm">Mail apps</h3>
        <ShareBars rows={withShares(r.clients, CLIENT_NAME).map((s) => ({ ...s, value: s.people }))} empty="No opens or clicks yet." />
      </div>
      <div className="flex flex-col gap-3">
        <h3 className="heading text-sm">Systems</h3>
        <ShareBars rows={withShares(r.systems, OS_NAME).map((s) => ({ ...s, value: s.people }))} style="violet" empty="No opens or clicks yet." />
      </div>
    </div>
  );
}

export function ProviderTable({ rows, caption }: { rows: CampaignAnalytics["providers"]; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line">
            {["Provider", "Sent", "Delivered", "Delayed", "Bounced", "Spam reports"].map((h, i) => (
              <th key={h} scope="col" className={`label px-4 py-2.5 text-[0.6875rem] text-muted ${i > 0 ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((p) => (
            <tr key={p.provider}>
              <td className="px-4 py-2">{REPORT_PROVIDER_NAME[p.provider] ?? p.provider}</td>
              <td className="px-4 py-2 text-right tabular-nums">{formatCount(p.sent)}</td>
              <td className="px-4 py-2 text-right tabular-nums">
                {formatCount(p.delivered)} <span className="text-muted">({percent(p.delivered, p.sent)})</span>
              </td>
              <td className="px-4 py-2 text-right tabular-nums">{formatCount(p.deferred)}</td>
              <td className="px-4 py-2 text-right tabular-nums">
                {formatCount(p.bounced)} <span className="text-muted">({percent(p.bounced, p.sent)})</span>
              </td>
              <td className="px-4 py-2 text-right tabular-nums">{formatCount(p.complained)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A sent (or sending) campaign's report. */
export function CampaignReport({ campaign }: { campaign: Campaign }) {
  const live = campaign.status === "sending" || campaign.status === "scheduled";
  const analytics = useQuery(`campaign-analytics:${campaign.id}`, () => api.analytics.report(campaign.id));
  // Subject-line test results come with the older report.
  const ab = useQuery(campaign.abTest ? `campaign-report:${campaign.id}` : null, () => api.campaigns.campaigns.report(campaign.id));
  useInterval(
    () => {
      analytics.reload();
      if (campaign.abTest) ab.reload();
    },
    15_000,
    live,
  );

  return (
    <>
      <Card>
        <CardHeader
          title="Report"
          description="Delivered, bounced and spam reports come from what receiving servers send back; some never report a delivery, so delivered can stay below sent. Opens are always an estimate."
        />
        <div className="flex flex-col gap-5 p-5">
          {campaign.segmentName ? (
            <p className="text-sm">
              <span className="text-muted">Sent to the segment</span> <strong>{campaign.segmentName}</strong> <span className="text-muted">of {campaign.listName}.</span>
            </p>
          ) : null}
          {ab.data?.abTest ? <AbTestReport campaign={campaign} ab={ab.data.abTest} onChosen={ab.reload} /> : null}
          {ab.data?.abTest ? <h3 className="heading text-sm">Totals</h3> : null}
          <QueryView query={analytics} compact>
            {(r) => (
              <>
                <Summary r={r} />
                <MachineNote r={r} />
              </>
            )}
          </QueryView>
        </div>
      </Card>
      {analytics.data ? (
        <>
          <Card>
            <CardHeader title="Activity over time" description="Opens and clicks that looked automatic are left out of the lines." />
            <div className="p-5">
              <Activity r={analytics.data} />
            </div>
          </Card>
          <Card>
            <CardHeader title="Links" description="Every tracked link with its clicks and the people who clicked it." />
            <div className="p-5">
              <Links r={analytics.data} campaign={campaign} />
            </div>
          </Card>
          <>
            <Card>
              <CardHeader title="Mail apps and devices" description="Worked out from each open's and click's browser details on this server; an estimate. Security scanners are left out." />
              <div className="p-5">
                <Devices r={analytics.data} />
              </div>
            </Card>
            <Card>
              <CardHeader title="By mailbox provider" description="Decided by each address's domain. Businesses using these providers with their own domain count as other." />
              <div className="p-5">
                <ProviderTable rows={analytics.data.providers} caption="Results by mailbox provider" />
              </div>
            </Card>
          </>
        </>
      ) : null}
      <RecipientsCard campaign={campaign} live={live} />
    </>
  );
}

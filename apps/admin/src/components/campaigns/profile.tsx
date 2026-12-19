"use client";

import { Ban, UserRound } from "lucide-react";
import Link from "next/link";
import { api } from "@/lib/api";
import type { ProfileEvent } from "@/lib/api/analytics-types";
import type { SubscriberStatus } from "@/lib/api/campaigns-types";
import { EVENT_LABEL, EVENT_TONE } from "@/lib/campaign-analytics";
import { formatCount, formatDate, formatDateTime } from "@/lib/format";
import { useListControls, useQuery } from "@/lib/hooks";
import { DetailView } from "../states";
import { ListCard, type Column } from "../table";
import { Badge, Card, CardHeader, DefinitionList, Notice, PageHeader } from "../ui";
import { SubscriberStatusBadge } from "./common";
import { Figure, FigureGrid } from "./report/charts";

const SOURCE: Record<string, string> = { form: "Sign-up form", import: "Import", manual: "Added by hand", api: "API" };
const SUPPRESSION: Record<string, string> = {
  unsubscribed: "They unsubscribed",
  complaint: "They reported a message as spam",
  hard_bounce: "The address does not exist",
  soft_bounce: "Repeated delivery failures",
  manual: "Added by an administrator",
};

function ActivityCard({ subscriberId }: { subscriberId: string }) {
  const controls = useListControls(50);
  const params = { page: controls.page, pageSize: controls.pageSize };
  const events = useQuery(`subscriber-activity:${subscriberId}:${controls.page}`, () => api.analytics.profileActivity(subscriberId, params));
  const columns: Column<ProfileEvent>[] = [
    { id: "at", header: "When", cell: (e) => <span className="whitespace-nowrap">{formatDateTime(e.at)}</span> },
    {
      id: "type",
      header: "What",
      cell: (e) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={EVENT_TONE[e.type] ?? "neutral"}>{EVENT_LABEL[e.type] ?? e.type}</Badge>
          {e.machine ? <span className="text-xs text-muted">looked automatic</span> : null}
        </div>
      ),
    },
    {
      id: "source",
      header: "Campaign or workflow",
      cell: (e) => (
        <div className="min-w-0">
          <Link href={e.source === "workflow" ? `/campaigns/workflows/${e.sourceId}` : `/campaigns/mailings/${e.sourceId}`} className="block max-w-[50vw] truncate hover:underline sm:max-w-xs">
            {e.sourceName}
          </Link>
          {e.source === "workflow" ? <span className="text-xs text-muted">Workflow</span> : null}
        </div>
      ),
    },
    {
      id: "detail",
      header: "Detail",
      hideBelow: "md",
      cell: (e) => (
        <span className="block max-w-xs truncate text-muted" title={e.detail || undefined}>
          {e.type === "bounced" ? (e.detail === "hard" ? "Address does not exist" : "Temporary") : e.detail || "—"}
        </span>
      ),
    },
  ];
  return (
    <section className="flex flex-col gap-3" aria-labelledby="profile-activity">
      <div>
        <h2 id="profile-activity" className="heading text-base">
          Activity
        </h2>
        <p className="mt-1 text-sm text-muted">Everything campaigns and workflows sent to this address, newest first. Opens are estimates.</p>
      </div>
      <ListCard
        query={events}
        controls={controls}
        columns={columns}
        rowKey={(e) => `${e.at}:${e.type}:${e.sourceId}:${e.detail}`}
        caption="Activity of this person"
        empty={<p className="px-5 py-10 text-center text-sm text-muted">Nothing has been sent to this address yet.</p>}
      />
    </section>
  );
}

/** One subscriber: consent, lists, segments and their whole history. */
export function SubscriberProfile({ id }: { id: string }) {
  const query = useQuery(`subscriber-profile:${id}`, () => api.analytics.profile(id));
  return (
    <DetailView query={query} title="Subscriber" icon={UserRound} back={{ href: "/campaigns/lists", label: "Lists" }}>
      {(p) => {
        const own = p.lists.find((l) => l.subscriberId === p.subscriberId);
        const back = own ? { href: `/campaigns/lists/${own.listId}`, label: own.listName } : { href: "/campaigns/lists", label: "Lists" };
        return (
          <>
            <PageHeader icon={UserRound} title={p.email} back={back} description={p.name || undefined} badge={own ? <SubscriberStatusBadge status={own.status as SubscriberStatus} /> : undefined} />
            <div className="flex flex-col gap-6">
              {p.suppression ? (
                <Notice tone="warn" icon={Ban} title="On the suppression list">
                  {SUPPRESSION[p.suppression.reason] ?? p.suppression.reason}, {formatDate(p.suppression.at)}. No campaign or workflow email goes to this address.
                  {p.suppression.detail ? ` ${p.suppression.detail}` : ""}
                </Notice>
              ) : null}
              <FigureGrid>
                <Figure label="Campaigns sent" value={formatCount(p.totals.campaigns)} />
                <Figure label="Opened (estimate)" value={formatCount(p.totals.opened)} hint="Campaigns with at least one open" />
                <Figure label="Clicked" value={formatCount(p.totals.clicked)} hint="Campaigns with at least one click" />
                <Figure label="Workflow emails" value={formatCount(p.totals.workflowMessages)} />
              </FigureGrid>
              <div className="grid gap-6 lg:grid-cols-2">
                <Card>
                  <CardHeader title="Consent" description={`How they agreed to receive ${p.consent.listName}.`} />
                  <div className="p-5">
                    <DefinitionList
                      items={[
                        { term: "How they joined", value: SOURCE[p.consent.source] ?? p.consent.source },
                        { term: "When", value: formatDateTime(p.consent.at) },
                        { term: "Recorded by", value: p.consent.by || "—" },
                        { term: "Confirmed by email", value: p.consent.confirmedAt ? formatDateTime(p.consent.confirmedAt) : "No" },
                        { term: "How they agreed", value: p.consent.note || "—" },
                        ...(p.consent.ip ? [{ term: "Address at sign-up", value: p.consent.ip }] : []),
                      ]}
                    />
                  </div>
                </Card>
                <Card>
                  <CardHeader title="Lists and segments" description="Every list of the organisation with this address, and the segments it is in right now." />
                  <div className="flex flex-col gap-5 p-5">
                    <ul className="flex flex-col divide-y divide-line">
                      {p.lists.map((l) => (
                        <li key={l.subscriberId} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                          <div className="min-w-0">
                            <Link href={`/campaigns/lists/${l.listId}`} className="font-semibold hover:underline">
                              {l.listName}
                            </Link>
                            <p className="text-xs text-muted">
                              Joined {formatDate(l.joinedAt)}
                              {l.unsubscribedAt ? `, unsubscribed ${formatDate(l.unsubscribedAt)}` : ""}
                              {l.subscriberId !== p.subscriberId ? (
                                <>
                                  {" · "}
                                  <Link href={`/campaigns/subscribers/${l.subscriberId}`} className="underline underline-offset-2">
                                    consent on this list
                                  </Link>
                                </>
                              ) : null}
                            </p>
                          </div>
                          <SubscriberStatusBadge status={l.status as SubscriberStatus} />
                        </li>
                      ))}
                    </ul>
                    <div>
                      <h3 className="label text-[0.6875rem] text-muted">Segments</h3>
                      {p.segments.length ? (
                        <ul className="mt-2 flex flex-wrap gap-2">
                          {p.segments.map((s) => (
                            <li key={s.id}>
                              <Badge tone="brand">
                                {s.name}
                                {p.lists.length > 1 ? ` (${s.listName})` : ""}
                              </Badge>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-sm text-muted">Not in any segment right now.</p>
                      )}
                    </div>
                  </div>
                </Card>
              </div>
              <ActivityCard subscriberId={p.subscriberId} />
            </div>
          </>
        );
      }}
    </DetailView>
  );
}

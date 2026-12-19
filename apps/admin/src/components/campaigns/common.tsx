"use client";

import { useRef, useState } from "react";
import type { CampaignStatus, SubscriberStatus, Verdict } from "@/lib/api/campaigns-types";
import { api } from "@/lib/api";
import { useQuery } from "@/lib/hooks";
import { useScope } from "../shell";
import { Badge, SelectField, cx, type Tone } from "../ui";

/**
 * Which organisation a new list, template or suppression belongs to. The
 * top bar's organisation filter decides when it is set; with one
 * organisation there is nothing to choose; otherwise the form asks.
 */
export function useOrgChoice() {
  const { organizations, organizationId } = useScope();
  const [chosen, setChosen] = useState("");
  const fixed = organizationId || (organizations.length === 1 ? (organizations[0]?.id ?? "") : "");
  const value = fixed || chosen;
  const picker = fixed ? null : (
    <SelectField
      label="Organisation"
      value={chosen}
      onChange={setChosen}
      placeholder="Choose an organisation"
      options={organizations.map((org) => ({ value: org.id, label: org.name }))}
    />
  );
  return { organizationId: value, picker, missing: !value };
}

/** Lists and sending domains for the organisation in scope, for pickers. */
export function useCampaignOptions(organizationId: string) {
  const query = organizationId ? { organizationId, pageSize: 100 } : { pageSize: 100 };
  const lists = useQuery(`campaign-list-options:${organizationId}`, () => api.campaigns.lists.list(query));
  const domains = useQuery(`sending-domain-options:${organizationId}`, () => api.campaigns.sendingDomains.list(query));
  return { lists, domains };
}

const CAMPAIGN_STATUS: Record<CampaignStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "sky" },
  sending: { label: "Sending", tone: "brand" },
  paused: { label: "Paused", tone: "warn" },
  sent: { label: "Sent", tone: "pass" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  const info = CAMPAIGN_STATUS[status] ?? { label: status, tone: "neutral" as Tone };
  return <Badge tone={info.tone}>{info.label}</Badge>;
}

export const SUBSCRIBER_STATUS: Record<SubscriberStatus, { label: string; tone: Tone }> = {
  pending: { label: "Waiting for confirmation", tone: "sky" },
  subscribed: { label: "Subscribed", tone: "pass" },
  unsubscribed: { label: "Unsubscribed", tone: "neutral" },
  bounced: { label: "Bounced", tone: "warn" },
  complained: { label: "Reported spam", tone: "danger" },
};

export function SubscriberStatusBadge({ status }: { status: SubscriberStatus }) {
  const info = SUBSCRIBER_STATUS[status] ?? { label: status, tone: "neutral" as Tone };
  return <Badge tone={info.tone}>{info.label}</Badge>;
}

const VERDICT: Record<Verdict, { label: string; tone: Tone }> = {
  good: { label: "Good", tone: "pass" },
  risky: { label: "Risky", tone: "warn" },
  bad: { label: "Bad", tone: "danger" },
};

export function VerdictBadge({ verdict }: { verdict: Verdict | null }) {
  if (!verdict) return <span className="text-sm text-muted">Not checked</span>;
  return <Badge tone={VERDICT[verdict].tone}>{VERDICT[verdict].label}</Badge>;
}

export const PROVIDER_NAME: Record<string, string> = {
  gmail: "Gmail",
  outlook: "Outlook and Hotmail",
  yahoo: "Yahoo and AOL",
  other: "Other providers",
};

export function rate(part: number, whole: number): string {
  if (!whole) return "–";
  const value = (part / whole) * 100;
  return `${value > 0 && value < 1 ? value.toFixed(1) : Math.round(value)}%`;
}

/** Tabs in the style of the domain page, with arrow-key movement. */
export function Tabs<T extends string>({
  tabs,
  labels,
  current,
  onChange,
  label,
}: {
  tabs: T[];
  labels: Record<T, string>;
  current: T;
  onChange: (tab: T) => void;
  label: string;
}) {
  const refs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const move = (delta: number) => {
    const next = tabs[(tabs.indexOf(current) + delta + tabs.length) % tabs.length];
    if (next === undefined) return;
    onChange(next);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={label}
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
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(tab)}
            className={cx(
              "-mb-px shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-semibold transition-colors",
              active ? "border-brand text-brand-text" : "border-transparent text-muted hover:text-ink",
            )}
          >
            {labels[tab]}
          </button>
        );
      })}
    </div>
  );
}

/** A row of numbers with labels, wrapping on narrow screens. */
export function Stats({ items }: { items: { label: string; value: React.ReactNode; hint?: string }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-3 lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="bg-surface px-4 py-3.5">
          <dt className="label text-[0.6875rem] text-muted">{item.label}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums">{item.value}</dd>
          {item.hint ? <dd className="mt-0.5 text-xs text-muted">{item.hint}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

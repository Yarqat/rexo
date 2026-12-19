"use client";

import Link from "next/link";
import { MailSearch, X } from "lucide-react";
import { useId, useState } from "react";
import { DeliverySettingsCard, RecipientStateBadge } from "@/components/delivery/trace-parts";
import { trackingLine } from "@/lib/tracking";
import { useMe } from "@/components/auth";
import { useScope } from "@/components/shell";
import { DeniedState, EmptyState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { Button, Card, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import type { TraceMessageSummary } from "@/lib/api/types";
import { dayBoundary, formatDateTime } from "@/lib/format";
import { useDebounced, useListControls, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";

const FILTER_INPUT = "h-10 w-full rounded-full border border-line-strong bg-surface px-4 text-base hover:border-ink/40 sm:text-sm";

function FilterField({ label, children }: { label: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0 flex-1 basis-44">
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-muted">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

interface Filters {
  sender: string;
  recipient: string;
  messageId: string;
  queueId: string;
  from: string;
  to: string;
}

const NO_FILTERS: Filters = { sender: "", recipient: "", messageId: "", queueId: "", from: "", to: "" };

function recipientsLine(message: TraceMessageSummary): string {
  const names = message.recipients.map((r) => r.address || "everyone still waiting");
  if (names.length === 0) return "No results yet";
  return names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(", ");
}

/** The worst result among the recipients, so a list row shows the news that needs attention. */
function worst(message: TraceMessageSummary) {
  return (
    message.recipients.find((r) => r.state === "bounced") ??
    message.recipients.find((r) => r.state === "deferred") ??
    message.recipients[0]
  );
}

export default function DeliveryTracePage() {
  const me = useMe();
  const allowed = can(me.roles, "mail");
  const { organizationId } = useScope();
  const controls = useListControls();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const typed = useDebounced(filters, 400);
  const rangeError = typed.from && typed.to && typed.from > typed.to ? "The start date is after the end date." : undefined;
  const queueIdError = typed.queueId.trim() && !/^[A-Fa-f0-9]{6,20}$/.test(typed.queueId.trim()) ? "A queue id is 6 to 20 characters: digits and the letters A to F." : undefined;

  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    sender: typed.sender.trim() || undefined,
    recipient: typed.recipient.trim() || undefined,
    messageId: typed.messageId.trim() || undefined,
    queueId: typed.queueId.trim() || undefined,
    from: dayBoundary(typed.from, "start"),
    to: dayBoundary(typed.to, "end"),
    organizationId: organizationId || undefined,
  };
  const valid = !rangeError && !queueIdError;
  const list = useQuery(allowed && valid ? `delivery:${JSON.stringify(params)}` : null, () => api.delivery.messages(params));
  const filtered = Object.values(filters).some(Boolean);

  const set = (name: keyof Filters) => (value: string) => {
    setFilters((current) => ({ ...current, [name]: value }));
    controls.setPage(1);
  };

  const columns: Column<TraceMessageSummary>[] = [
    {
      id: "message",
      header: "Message",
      cell: (message) => {
        const top = worst(message);
        return (
          <div className="min-w-0">
            <Link href={`/delivery/${message.id}`} className="block max-w-[70vw] truncate rounded font-semibold hover:text-brand-text sm:max-w-xs">
              {message.sender || "Bounce notice (no sender)"}
            </Link>
            <p className="max-w-[70vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">to {recipientsLine(message)}</p>
            {message.tracking ? <p className="max-w-[70vw] truncate text-xs text-muted sm:max-w-xs">{trackingLine(message.tracking)}</p> : null}
            <div className="mt-1.5 flex flex-wrap items-center gap-2 md:hidden">
              {top ? <RecipientStateBadge recipient={top} /> : null}
              <span className="nums text-xs text-muted">{formatDateTime(message.lastAt)}</span>
            </div>
          </div>
        );
      },
    },
    {
      id: "state",
      header: "Result",
      hideBelow: "md",
      cell: (message) => {
        const top = worst(message);
        return top ? (
          <div className="flex flex-col items-start gap-1">
            <RecipientStateBadge recipient={top} />
            {message.recipients.length > 1 ? <span className="text-xs text-muted">{message.recipients.length} recipients</span> : null}
          </div>
        ) : (
          <span className="text-muted">–</span>
        );
      },
    },
    { id: "queue", header: "Queue id", hideBelow: "lg", cell: (message) => <span className="font-mono text-[0.8125rem]">{message.queueId}</span> },
    { id: "at", header: "Last update", hideBelow: "md", cell: (message) => <span className="nums whitespace-nowrap text-muted">{formatDateTime(message.lastAt)}</span> },
  ];

  return (
    <>
      <PageHeader
        icon={MailSearch}
        tone="sky"
        title="Message trace"
        description="Follow a message after it left a mailbox, or check whether mail from outside arrived: every attempt for every recipient, with the receiving server's own words and what they mean."
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Your role does not include mail." />
        </Card>
      ) : (
        <>
          <Card className="mb-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-end gap-3">
              <FilterField label="From (sender)">
                {(id) => <input id={id} type="search" value={filters.sender} onChange={(e) => set("sender")(e.target.value)} placeholder="hana@example.org" className={FILTER_INPUT} />}
              </FilterField>
              <FilterField label="To (recipient)">
                {(id) => <input id={id} type="search" value={filters.recipient} onChange={(e) => set("recipient")(e.target.value)} placeholder="buyer@example.net" className={FILTER_INPUT} />}
              </FilterField>
              <FilterField label="Message-ID">
                {(id) => <input id={id} type="search" value={filters.messageId} onChange={(e) => set("messageId")(e.target.value)} placeholder="<…@example.org>" className={FILTER_INPUT} />}
              </FilterField>
              <FilterField label="Queue id">
                {(id) => <input id={id} type="search" value={filters.queueId} onChange={(e) => set("queueId")(e.target.value)} placeholder="4F2A1B2C3D" className={`${FILTER_INPUT} font-mono`} />}
              </FilterField>
              <FilterField label="From date">
                {(id) => <input id={id} type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set("from")(e.target.value)} className={FILTER_INPUT} />}
              </FilterField>
              <FilterField label="To date">
                {(id) => <input id={id} type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set("to")(e.target.value)} className={FILTER_INPUT} />}
              </FilterField>
              {filtered ? (
                <Button
                  variant="ghost"
                  icon={X}
                  onClick={() => {
                    setFilters(NO_FILTERS);
                    controls.setPage(1);
                  }}
                >
                  Clear filters
                </Button>
              ) : null}
            </div>
            {rangeError || queueIdError ? (
              <p className="mt-3 text-sm text-danger" role="alert">
                {rangeError ?? queueIdError}
              </p>
            ) : null}
          </Card>
          {valid ? (
            <ListCard
              query={list}
              controls={controls}
              columns={columns}
              rowKey={(message) => message.id}
              caption="Messages"
              searchLabel="Search addresses or ids"
              filtered={filtered || Boolean(organizationId)}
              empty={
                <EmptyState icon={MailSearch} tone="sky" title="No delivery results yet">
                  Results appear here a few seconds after Postfix tries to deliver a message. They are kept for a limited time, set by the server owner.
                </EmptyState>
              }
            />
          ) : null}
          <DeliverySettingsCard />
        </>
      )}
    </>
  );
}

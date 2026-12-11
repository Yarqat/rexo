"use client";

import { ScrollText, X } from "lucide-react";
import { useId, useState } from "react";
import { useMe } from "@/components/auth";
import { DeniedState, EmptyState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { Button, Card, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import type { AuditEvent } from "@/lib/api/types";
import { dayBoundary, formatDateTime } from "@/lib/format";
import { useListControls, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";

/** The API matches an exact action or everything under a prefix ending in "*". */
const ACTION_GROUPS = [
  { value: "", label: "Everything" },
  { value: "auth.*", label: "Sign-ins and two-step sign-in" },
  { value: "mailbox.*", label: "Mailboxes" },
  { value: "alias.*", label: "Aliases" },
  { value: "domain.*", label: "Domains" },
  { value: "organization.*", label: "Organisations" },
  { value: "admin.*", label: "Administrators" },
  { value: "api_token.*", label: "API tokens" },
  { value: "queue.*", label: "Mail queue" },
  { value: "setup.*", label: "First-run setup" },
  // sharing
  { value: "shared_mailbox.*", label: "Shared mailboxes" },
  { value: "delegation.*", label: "Delegation" },
  { value: "group.*", label: "Groups" },
];

const FILTER_INPUT =
  "h-10 w-full rounded-full border border-line-strong bg-surface px-4 text-base hover:border-ink/40 sm:text-sm";

function FilterField({ label, children }: { label: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0 flex-1 basis-36">
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-muted">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

export default function AuditPage() {
  const me = useMe();
  const allowed = can(me.roles, "audit");
  const controls = useListControls();
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const rangeError = from && to && from > to ? "The start date is after the end date." : undefined;

  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    action: action || undefined,
    from: dayBoundary(from, "start"),
    to: dayBoundary(to, "end"),
  };
  const list = useQuery(allowed && !rangeError ? `audit:${JSON.stringify(params)}` : null, () => api.audit(params));
  const filtered = Boolean(action || from || to);

  const change = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    controls.setPage(1);
  };

  const columns: Column<AuditEvent>[] = [
    {
      id: "at",
      header: "When",
      cell: (event) => (
        <div className="min-w-0">
          <p className="nums whitespace-nowrap">{formatDateTime(event.at)}</p>
          <div className="mt-1 text-[0.8125rem] md:hidden">
            <p className="break-all font-mono">{event.action}</p>
            <p className="max-w-[70vw] truncate text-muted">
              {event.actor}
              {event.target ? ` → ${event.target}` : ""}
            </p>
          </div>
        </div>
      ),
    },
    { id: "actor", header: "Who", hideBelow: "md", cell: (event) => <span className="block max-w-[14rem] truncate">{event.actor}</span> },
    { id: "action", header: "What", hideBelow: "md", cell: (event) => <span className="font-mono text-[0.8125rem]">{event.action}</span> },
    { id: "target", header: "On", hideBelow: "md", cell: (event) => <span className="block max-w-[16rem] truncate text-muted">{event.target || "–"}</span> },
    { id: "ip", header: "From address", hideBelow: "lg", cell: (event) => <span className="font-mono text-[0.8125rem] text-muted">{event.ip || "–"}</span> },
  ];

  return (
    <>
      <PageHeader
        icon={ScrollText}
        tone="violet"
        title="Audit log"
        description="A record of every change made through this panel or the API, newest first: who did it, what they did, and from where."
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Your role does not include the audit log." />
        </Card>
      ) : (
        <>
          <Card className="mb-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-end gap-3">
              <FilterField label="Kind of change">
                {(id) => (
                  <select id={id} value={action} onChange={(event) => change(setAction)(event.target.value)} className={FILTER_INPUT}>
                    {ACTION_GROUPS.map((group) => (
                      <option key={group.value} value={group.value}>
                        {group.label}
                      </option>
                    ))}
                  </select>
                )}
              </FilterField>
              <FilterField label="From date">
                {(id) => (
                  <input id={id} type="date" value={from} max={to || undefined} onChange={(event) => change(setFrom)(event.target.value)} className={FILTER_INPUT} />
                )}
              </FilterField>
              <FilterField label="To date">
                {(id) => (
                  <input id={id} type="date" value={to} min={from || undefined} onChange={(event) => change(setTo)(event.target.value)} className={FILTER_INPUT} />
                )}
              </FilterField>
              {filtered ? (
                <Button
                  variant="ghost"
                  icon={X}
                  onClick={() => {
                    setAction("");
                    setFrom("");
                    setTo("");
                    controls.setPage(1);
                  }}
                >
                  Clear filters
                </Button>
              ) : null}
            </div>
            {rangeError ? (
              <p className="mt-3 text-sm text-danger" role="alert">
                {rangeError}
              </p>
            ) : null}
          </Card>
          {rangeError ? null : (
            <ListCard
              query={list}
              controls={controls}
              columns={columns}
              rowKey={(event) => event.id}
              caption="Audit log"
              searchLabel="Search the log"
              filtered={filtered}
              empty={
                <EmptyState icon={ScrollText} tone="violet" title="Nothing recorded yet">
                  Changes will be listed here as soon as someone makes one.
                </EmptyState>
              }
            />
          )}
        </>
      )}
    </>
  );
}

"use client";

import { CircleCheck, Eye, Inbox, RotateCw, ShieldAlert, Trash2 } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "@/components/dialog";
import { HeldMessageDialog } from "@/components/mail-ops/held-message";
import { useDomainOptions } from "@/components/mailboxes";
import { useScope } from "@/components/shell";
import { EmptyState } from "@/components/states";
import { FilterSelect, ListCard, type Column } from "@/components/table";
import { useToast } from "@/components/toast";
import { Badge, Button, IconButton, Notice, PageHeader } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { QuarantineItem, QuarantineListParams } from "@/lib/api";
import { formatDateTime, relativeTime } from "@/lib/format";
import { useListControls, useQuery } from "@/lib/hooks";
import { formatScore, heldMailError, QUARANTINE_STATUS_LABEL } from "@/lib/mail-ops";

type StatusFilter = NonNullable<QuarantineListParams["status"]>;

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "held", label: "Held" },
  { value: "released", label: "Delivered" },
  { value: "deleted", label: "Deleted" },
  { value: "expired", label: "Expired" },
];

export default function HeldMailPage() {
  const toast = useToast();
  const { organizationId } = useScope();
  const controls = useListControls();
  const [status, setStatus] = useState<StatusFilter>("held");
  const [domainId, setDomainId] = useState("");
  const [viewing, setViewing] = useState<QuarantineItem | null>(null);
  const [acting, setActing] = useState<{ item: QuarantineItem; action: "release" | "delete" } | null>(null);
  const domains = useDomainOptions(organizationId);

  const params: QuarantineListParams = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    status,
    domainId: domainId || undefined,
    organizationId: organizationId || undefined,
  };
  const list = useQuery(`quarantine:${JSON.stringify(params)}`, () => api.quarantine.list(params));

  const columns: Column<QuarantineItem>[] = [
    {
      id: "message",
      header: "Message",
      cell: (item) => (
        <div className="min-w-0">
          <button type="button" onClick={() => setViewing(item)} className="block max-w-[70vw] truncate text-left font-semibold hover:text-brand-text sm:max-w-md">
            {item.subject || "(no subject)"}
          </button>
          <p className="max-w-[70vw] truncate text-[0.8125rem] text-muted sm:max-w-md">From {item.sender || "an empty sender"}</p>
          <p className="max-w-[70vw] truncate text-[0.8125rem] text-muted sm:max-w-md">To {item.recipients.join(", ")}</p>
          <p className="mt-1 text-xs text-muted md:hidden">
            {relativeTime(item.receivedAt)} · score {formatScore(item.score)}
          </p>
        </div>
      ),
    },
    { id: "domain", header: "Domain", hideBelow: "lg", cell: (item) => <span className="text-muted">{item.domainName}</span> },
    { id: "score", header: "Spam score", hideBelow: "md", align: "right", cell: (item) => <span className="nums">{formatScore(item.score)}</span> },
    {
      id: "when",
      header: status === "held" ? "Held" : "Decided",
      hideBelow: "md",
      cell: (item) =>
        status === "held" ? (
          <span className="whitespace-nowrap text-muted" title={formatDateTime(item.receivedAt)}>
            {relativeTime(item.receivedAt)}
            {item.expiresAt ? <span className="block text-xs">Deleted {formatDateTime(item.expiresAt)}</span> : null}
          </span>
        ) : (
          <span className="whitespace-nowrap text-muted">
            <Badge tone={item.status === "released" ? "pass" : "neutral"}>{QUARANTINE_STATUS_LABEL[item.status]}</Badge>
            <span className="mt-1 block text-xs">
              {relativeTime(item.decidedAt)}
              {item.decidedBy ? ` by ${item.decidedBy}` : ""}
            </span>
          </span>
        ),
    },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (item) => (
        <span className="inline-flex items-center gap-1">
          <IconButton icon={Eye} label={`Look at the message from ${item.sender || "an empty sender"}`} onClick={() => setViewing(item)} />
          {item.status === "held" ? (
            <>
              <IconButton icon={Inbox} label="Deliver this message" onClick={() => setActing({ item, action: "release" })} />
              <IconButton icon={Trash2} tone="danger" label="Delete this message" onClick={() => setActing({ item, action: "delete" })} />
            </>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        icon={ShieldAlert}
        tone="pink"
        title="Held mail"
        description="Mail that looked like spam, held for review instead of being refused. Only domains set to hold spam (on each domain's Settings tab) send mail here."
        actions={
          <Button variant="outline" icon={RotateCw} busy={list.refreshing} onClick={list.reload}>
            Refresh
          </Button>
        }
      />
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(item) => item.id}
        caption="Held mail"
        searchLabel="Search by sender, subject or recipient"
        filtered={status !== "held" || domainId !== ""}
        filters={
          <>
            <FilterSelect
              label="Status"
              value={status}
              onChange={(value) => {
                setStatus(value as StatusFilter);
                controls.setPage(1);
              }}
              options={STATUS_OPTIONS}
            />
            {domains.data && domains.data.items.length > 1 ? (
              <FilterSelect
                label="Domain"
                value={domainId}
                onChange={(value) => {
                  setDomainId(value);
                  controls.setPage(1);
                }}
                options={[{ value: "", label: "All domains" }, ...domains.data.items.map((d) => ({ value: d.id, label: d.displayName }))]}
              />
            ) : null}
          </>
        }
        empty={
          <EmptyState icon={CircleCheck} tone="pass" title="Nothing is held">
            No mail is waiting for review. To hold spam instead of refusing it, open a domain and turn it on under Settings, Spam handling.
          </EmptyState>
        }
      />
      {status === "held" ? (
        <Notice tone="neutral" className="mt-6">
          Delivering a message sends it to all its recipients. Deleting it removes it for everyone, and the sender is not told.
        </Notice>
      ) : null}

      <HeldMessageDialog
        item={viewing}
        onClose={() => setViewing(null)}
        onAction={(item, action) => {
          setViewing(null);
          setActing({ item, action });
        }}
      />

      <ConfirmDialog
        open={acting !== null}
        onClose={() => setActing(null)}
        title={acting?.action === "release" ? "Deliver this message?" : "Delete this message?"}
        confirmLabel={acting?.action === "release" ? "Deliver" : "Delete"}
        danger={acting?.action !== "release"}
        onConfirm={async () => {
          if (!acting) return;
          try {
            if (acting.action === "release") await api.quarantine.release(acting.item.id);
            else await api.quarantine.remove(acting.item.id);
          } catch (caught) {
            const error = toApiError(caught);
            if (error.code === "no_longer_held") {
              toast(heldMailError(caught), "error");
              list.reload();
              return;
            }
            // The API's own sentence (for example "the mail server could not be reached") is shown in the dialog.
            throw caught;
          }
          toast(acting.action === "release" ? "The message is on its way to its recipients." : "The message was deleted.");
          list.reload();
        }}
      >
        {acting?.action === "release" ? (
          <>
            <strong>{acting.item.subject || "(no subject)"}</strong> from <strong>{acting.item.sender || "an empty sender"}</strong> will be
            delivered to {acting.item.recipients.join(", ")}. Only do this if you are sure it is not spam or a scam.
          </>
        ) : (
          <>
            <strong>{acting?.item.subject || "(no subject)"}</strong> from <strong>{acting?.item.sender || "an empty sender"}</strong> will be
            deleted and cannot be brought back.
          </>
        )}
      </ConfirmDialog>
    </>
  );
}

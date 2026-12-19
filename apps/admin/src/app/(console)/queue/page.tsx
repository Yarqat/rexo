"use client";

import { CircleCheck, RotateCw, Send, Trash2, Zap } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { ConfirmDialog } from "@/components/dialog";
import { DeniedState, EmptyState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, IconButton, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import type { QueueItem } from "@/lib/api/types";
import { formatBytes, formatDateTime, relativeTime } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";

/** Postfix's queue names in plain words. */
const QUEUE_LABEL: Record<string, string> = {
  active: "Being sent now",
  deferred: "Waiting to retry",
  hold: "On hold",
  incoming: "Just arrived",
};

function Recipients({ item }: { item: QueueItem }) {
  if (item.recipients.length === 0) return <span className="text-muted">Unknown</span>;
  return (
    <ul className="flex flex-col gap-1.5">
      {item.recipients.map((recipient, index) => (
        <li key={`${recipient.address}:${index}`} className="min-w-0">
          <span className="block max-w-[60vw] truncate sm:max-w-[16rem]">{recipient.address}</span>
          {recipient.delayReason ? (
            <span className="prose-body block max-w-[60vw] break-words text-[0.8125rem] text-warn sm:max-w-xs">{recipient.delayReason}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export default function QueuePage() {
  const me = useMe();
  const toast = useToast();
  const allowed = can(me.roles, "queue");
  const controls = useListControls();
  const [deleting, setDeleting] = useState<QueueItem | null>(null);
  const [confirmFlush, setConfirmFlush] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined };
  const list = useQuery(allowed ? `queue:${JSON.stringify(params)}` : null, () => api.queue.list(params));

  const retry = useAction(async (item: QueueItem) => {
    setRetryingId(item.id);
    try {
      await api.queue.retry(item.id);
    } finally {
      setRetryingId(null);
    }
  });

  const retryNow = async (item: QueueItem) => {
    const result = await retry.run(item);
    if (result.ok) {
      toast(`Trying to deliver ${item.id} again now.`);
      list.reload();
    } else {
      toast(`Could not retry ${item.id}. ${result.error.message}`, "error");
    }
  };

  const columns: Column<QueueItem>[] = [
    {
      id: "message",
      header: "Message",
      cell: (item) => (
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[0.8125rem] font-semibold">{item.id}</span>
            <Badge tone={item.queueName === "active" ? "brand" : item.queueName === "hold" ? "danger" : "neutral"}>
              {QUEUE_LABEL[item.queueName] ?? item.queueName}
            </Badge>
          </p>
          <p className="mt-0.5 max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-[15rem]">
            From {item.sender || "the mail system"}
          </p>
          <div className="mt-2 text-[0.8125rem] md:hidden">
            <Recipients item={item} />
            <p className="mt-1.5 text-muted">Arrived {relativeTime(item.arrivedAt)}</p>
          </div>
        </div>
      ),
    },
    { id: "recipients", header: "To, and why it is waiting", hideBelow: "md", cell: (item) => <Recipients item={item} /> },
    {
      id: "arrived",
      header: "Arrived",
      hideBelow: "md",
      cell: (item) => (
        <span className="whitespace-nowrap text-muted" title={formatDateTime(item.arrivedAt)}>
          {relativeTime(item.arrivedAt)}
        </span>
      ),
    },
    { id: "size", header: "Size", hideBelow: "lg", cell: (item) => <span className="nums whitespace-nowrap text-muted">{formatBytes(item.size)}</span> },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (item) => (
        <span className="inline-flex items-center gap-1">
          <IconButton
            icon={RotateCw}
            label={`Try to deliver ${item.id} again now`}
            busy={retryingId === item.id}
            disabled={retry.busy}
            onClick={() => void retryNow(item)}
          />
          <IconButton icon={Trash2} tone="danger" label={`Delete ${item.id} from the queue`} onClick={() => setDeleting(item)} />
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        icon={Send}
        tone="sun"
        title="Mail queue"
        description="Messages the server has accepted but not yet delivered. It keeps retrying on its own. If a message still cannot be delivered, it is returned to the sender."
        actions={
          allowed ? (
            <>
              <Button variant="outline" icon={RotateCw} busy={list.refreshing} onClick={list.reload}>
                Refresh
              </Button>
              <Button icon={Zap} onClick={() => setConfirmFlush(true)} disabled={!list.data || list.data.total === 0}>
                Retry all now
              </Button>
            </>
          ) : undefined
        }
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Only the server owner can see the mail queue." />
        </Card>
      ) : (
        <ListCard
          query={list}
          controls={controls}
          columns={columns}
          rowKey={(item) => item.id}
          caption="Messages waiting in the mail queue"
          searchLabel="Search by ID, sender or recipient"
          // Oldest first, as the API sorts it: the messages that have waited longest come first.
          empty={
            <EmptyState icon={CircleCheck} tone="pass" title="The queue is empty">
              Every message has been delivered or handed on. Nothing is waiting.
            </EmptyState>
          }
        />
      )}

      <ConfirmDialog
        open={confirmFlush}
        onClose={() => setConfirmFlush(false)}
        title="Retry every waiting message now?"
        confirmLabel="Retry all now"
        danger={false}
        onConfirm={async () => {
          await api.queue.flush();
          toast("The server is trying every waiting message again.");
          list.reload();
        }}
      >
        The server will try to deliver all {list.data?.total ?? 0} waiting messages straight away instead of at their next scheduled attempt.
        Messages that still cannot be delivered stay in the queue.
      </ConfirmDialog>

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this message from the queue?"
        confirmLabel="Delete message"
        onConfirm={async () => {
          if (!deleting) return;
          await api.queue.remove(deleting.id);
          toast(`${deleting.id} was deleted from the queue.`);
          list.reload();
        }}
      >
        Message <strong className="font-mono">{deleting?.id}</strong> from <strong>{deleting?.sender || "the mail system"}</strong> to{" "}
        <strong>{deleting?.recipients.map((recipient) => recipient.address).join(", ") || "unknown recipients"}</strong> will never be
        delivered, and the sender will not be told.
      </ConfirmDialog>
    </>
  );
}

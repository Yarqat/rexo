"use client";

import { CircleAlert, Inbox, Trash2 } from "lucide-react";
import { Dialog } from "@/components/dialog";
import { LoadingState } from "@/components/states";
import { Badge, Button, DefinitionList, Notice } from "@/components/ui";
import { api } from "@/lib/api";
import type { QuarantineItem } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import { useQuery } from "@/lib/hooks";
import { formatScore, heldMailError, QUARANTINE_STATUS_LABEL } from "@/lib/mail-ops";

/**
 * One held message: a few headers and a plain-text preview. The preview is
 * text from the API, shown as text, never as HTML, so nothing in a spam
 * message can run or load anything here.
 */
export function HeldMessageDialog({
  item,
  onClose,
  onAction,
}: {
  item: QuarantineItem | null;
  onClose: () => void;
  onAction: (item: QuarantineItem, action: "release" | "delete") => void;
}) {
  const detail = useQuery(item ? `quarantine-detail:${item.id}` : null, () => api.quarantine.get(item?.id ?? ""));
  const shown = detail.data ?? null;
  const held = (shown ?? item)?.status === "held";
  return (
    <Dialog
      open={item !== null}
      onClose={onClose}
      size="lg"
      title={item?.subject || "(no subject)"}
      description={item ? `From ${item.sender || "an empty sender"}` : undefined}
      footer={
        item && held ? (
          <>
            <Button variant="danger-outline" icon={Trash2} onClick={() => onAction(item, "delete")}>
              Delete
            </Button>
            <Button icon={Inbox} onClick={() => onAction(item, "release")}>
              Deliver
            </Button>
          </>
        ) : undefined
      }
    >
      {!item ? null : detail.error ? (
        <Notice tone="danger" icon={CircleAlert} title="The message could not be opened">
          {heldMailError(detail.error)}
        </Notice>
      ) : !shown ? (
        <LoadingState label="Opening the message" compact />
      ) : (
        <div className="flex flex-col gap-5">
          <DefinitionList
            items={[
              { term: "Status", value: <Badge tone={shown.status === "held" ? "warn" : "neutral"}>{QUARANTINE_STATUS_LABEL[shown.status]}</Badge> },
              { term: "To", value: <span className="break-all">{shown.recipients.join(", ")}</span> },
              { term: "Domain", value: shown.domainName },
              { term: "Spam score", value: <span className="nums">{formatScore(shown.score)}</span> },
              { term: "Held", value: formatDateTime(shown.receivedAt) },
              { term: "Deleted automatically", value: shown.expiresAt ? formatDateTime(shown.expiresAt) : "Not applicable" },
              { term: "Size", value: formatBytes(shown.size) },
            ]}
          />
          {shown.headers.length > 0 ? (
            <div>
              <p className="label mb-2 text-[0.6875rem] text-muted">Headers</p>
              <dl className="flex flex-col gap-1.5 text-[0.8125rem]">
                {shown.headers.map((header) => (
                  <div key={header.name} className="grid gap-x-3 sm:grid-cols-[9rem_1fr]">
                    <dt className="font-mono text-muted">{header.name}</dt>
                    <dd className="break-all">{header.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
          {shown.status === "held" ? (
            <div>
              <p className="label mb-2 text-[0.6875rem] text-muted">Text of the message (links are not clickable)</p>
              {shown.preview ? (
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-blush p-4 font-mono text-[0.8125rem] leading-relaxed">
                  {shown.preview}
                </pre>
              ) : (
                <p className="text-sm text-muted">The message has no readable text.</p>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted">
              This message is no longer held{shown.decidedBy ? `; ${QUARANTINE_STATUS_LABEL[shown.status].toLowerCase()} by ${shown.decidedBy}` : ""}, so its
              contents are not available here.
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

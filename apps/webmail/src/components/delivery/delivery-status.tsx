"use client";

import { AlertTriangle, CheckCheck, ChevronDown, Clock, Eye, MailCheck, Send, XCircle } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError } from "@/lib/client/api";
import { fullDate, shortDate } from "@/lib/client/format";
import { badgeFor, type DeliveryStatusResponse, type MessageDelivery, type RecipientDelivery, type SentBadge } from "@/lib/shared/delivery";
import type { Address } from "@/lib/shared/types";
import { cx } from "../ui";

const post = (ids: string[]) => api<DeliveryStatusResponse>("/mailapi/delivery/status", { method: "POST", body: { messageIds: ids } });

/** Delivery status of several sent messages at once, for the list. Keyed so one request serves a page. */
export function useSentStatuses(messageIds: string[], enabled: boolean): Map<string, MessageDelivery> {
  const ids = [...new Set(messageIds.filter(Boolean))].sort();
  const { data } = useSWR<DeliveryStatusResponse, ApiError>(enabled && ids.length > 0 ? ["delivery-status", ...ids] : null, () => post(ids), {
    revalidateOnFocus: false,
    refreshInterval: 60_000,
  });
  return new Map((data?.items ?? []).map((item) => [item.messageId, item]));
}

const BADGES: Record<Exclude<SentBadge, null>, { label: string; icon: typeof Send; className: string }> = {
  bounced: { label: "Not delivered to someone", icon: XCircle, className: "text-[var(--danger)]" },
  deferred: { label: "Delivery delayed", icon: Clock, className: "text-warn" },
  delivered: { label: "Delivered", icon: CheckCheck, className: "text-pass" },
  read: { label: "Read receipt received", icon: Eye, className: "text-brand-text" },
};

/** A small icon in the Sent list: the worst news first. */
export function SentBadgeIcon({ item }: { item: MessageDelivery | undefined }) {
  const badge = badgeFor(item);
  if (!badge) return null;
  const { label, icon: Icon, className } = BADGES[badge];
  return (
    <span title={label} className={cx("inline-flex shrink-0", className)}>
      <Icon className="size-3.5" aria-hidden />
      <span className="sr-only">{label}.</span>
    </span>
  );
}

interface RowState {
  label: string;
  tone: string;
  icon: typeof Send;
  when: string | null;
  reason: string | null;
}

function rowState(r: RecipientDelivery | undefined): RowState {
  if (!r) return { label: "Sent", tone: "bg-blush text-muted", icon: Send, when: null, reason: null };
  if (r.state === "delivered") {
    return { label: r.local ? "Delivered" : "Delivered to their server", tone: "bg-mint-tint text-pass", icon: CheckCheck, when: r.at, reason: null };
  }
  if (r.state === "deferred") return { label: "Delayed", tone: "bg-sun-tint text-warn", icon: Clock, when: r.at, reason: r.reason };
  return { label: "Bounced", tone: "bg-pink-tint text-[var(--danger)]", icon: XCircle, when: r.at, reason: r.reason };
}

/**
 * Per-recipient delivery state of one sent message, shown in the reader.
 * Recipients the delivery system has not reported on yet show as "Sent".
 */
export function DeliveryPanel({ messageId, recipients }: { messageId: string; recipients: Address[] }) {
  const { data, error, isLoading } = useSWR<DeliveryStatusResponse, ApiError>(messageId ? ["delivery-status", messageId] : null, () => post([messageId]), {
    revalidateOnFocus: true,
    refreshInterval: 60_000,
  });
  if (!messageId || error || isLoading || !data || !data.available) return null;
  const item = data.items[0];
  const reported = new Map((item?.recipients ?? []).map((r) => [r.address.toLowerCase(), r]));
  const receipts = new Map((item?.receipts ?? []).map((r) => [r.recipient.toLowerCase(), r]));
  // Everyone the message was addressed to, then anyone the server reported that the headers do not show (aliases, Bcc copies).
  const addresses = [...new Set([...recipients.map((a) => a.address.toLowerCase()), ...reported.keys()])].filter(Boolean);
  if (addresses.length === 0) return null;

  return (
    <section aria-label="Delivery" className="mb-3 rounded-xl border border-line bg-bg/60 px-3 py-2.5 text-xs">
      <h3 className="label mb-1.5 flex items-center gap-1.5 text-muted">
        <MailCheck className="size-3.5" aria-hidden /> Delivery
      </h3>
      <ul className="grid gap-1.5">
        {addresses.map((address) => (
          <RecipientRow key={address} address={address} delivery={reported.get(address)} receipt={receipts.get(address)} />
        ))}
      </ul>
      {item?.readSignal && (
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-muted">
          <Eye className="size-3.5 shrink-0" aria-hidden />
          {item.readSignal.firstOpenedAt ? (
            <span>
              Opened (approximate), first on <time dateTime={item.readSignal.firstOpenedAt}>{fullDate(item.readSignal.firstOpenedAt)}</time>.
            </span>
          ) : (
            <span>Not opened yet, as far as can be told.</span>
          )}
          <span>This is a rough guide: many mail apps block the signal or open it on their own.</span>
        </p>
      )}
    </section>
  );
}

function RecipientRow({ address, delivery, receipt }: { address: string; delivery: RecipientDelivery | undefined; receipt: { disposition: string; at: string } | undefined }) {
  const [open, setOpen] = useState(false);
  const state = rowState(delivery);
  const Icon = state.icon;
  const hasDetails = !!delivery && (delivery.detail || delivery.events.length > 1);
  return (
    <li className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 max-w-full truncate font-medium">{address}</span>
        <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold", state.tone)}>
          <Icon className="size-3" aria-hidden />
          {state.label}
          {state.when && (
            <time dateTime={state.when} title={fullDate(state.when)} className="font-normal tabular-nums">
              {shortDate(state.when)}
            </time>
          )}
        </span>
        {receipt?.disposition === "displayed" && (
          <span className="inline-flex items-center gap-1 rounded-full bg-brand-tint px-2 py-0.5 font-semibold text-brand-text">
            <Eye className="size-3" aria-hidden /> Read
            <time dateTime={receipt.at} title={fullDate(receipt.at)} className="font-normal tabular-nums">
              {shortDate(receipt.at)}
            </time>
          </span>
        )}
        {receipt?.disposition === "deleted" && <span className="rounded-full bg-blush px-2 py-0.5 text-muted">Deleted without being read</span>}
        {hasDetails && (
          <button type="button" className="ml-auto inline-flex items-center gap-0.5 text-muted hover:text-ink" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            Details <ChevronDown className={cx("size-3 transition-transform", open && "rotate-180")} aria-hidden />
          </button>
        )}
      </div>
      {state.reason && (
        <p className="mt-0.5 flex items-start gap-1 text-muted">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span>
            {state.reason}
            {delivery?.state === "deferred" && " Rexo keeps trying automatically."}
          </span>
        </p>
      )}
      {open && delivery && (
        <ol className="mt-1.5 grid gap-1 border-l-2 border-line pl-2.5">
          {delivery.events.map((e) => (
            <li key={e.id}>
              <span className="font-semibold">{STATUS_WORDS[e.status] ?? e.status}</span>{" "}
              <time dateTime={e.at} className="tabular-nums text-muted">
                {fullDate(e.at)}
              </time>
              {e.detail && <span className="block break-words font-mono text-[0.7rem] text-muted">{e.detail}</span>}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

const STATUS_WORDS: Record<string, string> = { sent: "Delivered", deferred: "Delayed", bounced: "Bounced", expired: "Gave up" };

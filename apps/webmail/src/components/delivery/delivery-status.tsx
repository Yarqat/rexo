"use client";

import { AlertTriangle, CheckCheck, ChevronDown, Clock, Eye, Link2, MailCheck, MousePointerClick, Send, XCircle } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher } from "@/lib/client/api";
import type { TrackingDetail } from "@/lib/client/mail-types";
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
  // Opens and clicks, for messages sent with tracking on. Nothing shows when it was off.
  const tracking = useSWR<TrackingDetail, ApiError>(messageId ? `/mailapi/tracking/${encodeURIComponent(messageId)}` : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const deliveryShown = !!messageId && !error && !isLoading && !!data && data.available;
  const track = tracking.data && (tracking.data.opens > 0 || tracking.data.clicks > 0 || tracking.data.links.length > 0) ? tracking.data : null;
  if (!deliveryShown && !track) return null;
  const item = data?.items[0];
  const reported = new Map((item?.recipients ?? []).map((r) => [r.address.toLowerCase(), r]));
  const receipts = new Map((item?.receipts ?? []).map((r) => [r.recipient.toLowerCase(), r]));
  // Everyone the message was addressed to, then anyone the server reported that the headers do not show (aliases, Bcc copies).
  const addresses = deliveryShown ? [...new Set([...recipients.map((a) => a.address.toLowerCase()), ...reported.keys()])].filter(Boolean) : [];
  if (addresses.length === 0 && !track) return null;

  return (
    <section aria-label="What happened to your message" className="mb-3 rounded-2xl border border-line bg-blush/50 px-3.5 py-3 text-xs">
      <h3 className="mb-2 flex items-center gap-1.5 text-[0.8rem] font-semibold">
        <MailCheck className="size-4 text-brand-text" aria-hidden /> What happened to your message
      </h3>
      {addresses.length > 0 && (
        <ul className="grid gap-1.5">
          {addresses.map((address) => (
            <RecipientRow key={address} address={address} delivery={reported.get(address)} receipt={receipts.get(address)} />
          ))}
        </ul>
      )}
      {track && <TrackingSection track={track} />}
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

const CLIENT_WORDS: Record<string, string> = { desktop: "Desktop app", mobile: "Phone", webmail: "Webmail", proxy: "Image proxy", unknown: "Unknown app" };

/** Opens and link clicks of one tracked message: a summary, the links, and a timeline. */
function TrackingSection({ track }: { track: TrackingDetail }) {
  const [all, setAll] = useState(false);
  const events = [...track.events].sort((a, b) => b.at.localeCompare(a.at));
  const shown = all ? events : events.slice(0, 5);
  return (
    <div className="mt-3 border-t border-line pt-3">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1 font-semibold">
          <Eye className="size-3.5 text-brand-text" aria-hidden />
          {track.opens === 0 ? "Not opened yet" : `Opened ${track.opens}×`}
          {track.uniqueOpens > 0 && <span className="font-normal text-muted">by about {track.uniqueOpens === 1 ? "1 reader" : `${track.uniqueOpens} readers`}</span>}
        </span>
        <span className="inline-flex items-center gap-1 font-semibold">
          <MousePointerClick className="size-3.5 text-brand-text" aria-hidden />
          {track.clicks === 1 ? "1 click" : `${track.clicks} clicks`}
        </span>
        {track.lastEventAt && (
          <span className="text-muted">
            Last <time dateTime={track.lastEventAt}>{shortDate(track.lastEventAt)}</time>
          </span>
        )}
      </p>
      {track.links.length > 0 && (
        <ul className="mt-2 grid gap-1" aria-label="Links">
          {track.links.map((l) => (
            <li key={l.index} className="flex items-center gap-2">
              <Link2 className="size-3 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate font-mono text-[0.7rem]" title={l.url}>
                {l.url.replace(/^https?:\/\//, "")}
              </span>
              <span className="shrink-0 tabular-nums text-muted">{l.clicks === 1 ? "1 click" : `${l.clicks} clicks`}</span>
            </li>
          ))}
        </ul>
      )}
      {events.length > 0 && (
        <ol className="mt-2.5 grid gap-1 border-l-2 border-line pl-2.5" aria-label="Timeline">
          {shown.map((e, i) => (
            <li key={`${e.at}-${i}`} className="flex flex-wrap items-baseline gap-x-1.5">
              <span className="font-medium">{e.kind === "open" ? "Opened" : `Clicked ${track.links.find((l) => l.index === e.link)?.url.replace(/^https?:\/\//, "").slice(0, 40) ?? "a link"}`}</span>
              <time dateTime={e.at} title={fullDate(e.at)} className="tabular-nums text-muted">
                {fullDate(e.at)}
              </time>
              <span className="text-muted">· {CLIENT_WORDS[e.client] ?? e.client}</span>
              {e.likelyAutomatic && (
                <span className="rounded bg-sun-tint px-1 text-[0.65rem] font-semibold text-sun-ink" title="Opened within seconds of delivery, or by a service that fetches images for the reader. It may not be a person.">
                  May be automatic
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {events.length > 5 && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-1.5 font-semibold text-brand-text hover:underline">
          {all ? "Show fewer" : `Show all ${events.length} events`}
        </button>
      )}
      <p className="mt-2 text-muted">A rough guide: some mail apps block tracking, others open messages on their own.</p>
    </div>
  );
}

"use client";

import { AlertTriangle, Loader2, Send, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { api, fetcher, messageOf } from "@/lib/client/api";
import { SCHEDULED_AFTER_MS } from "@/lib/client/mail-types";
import type { OutboxItem, RestoredCompose } from "@/lib/shared/types";

/** A message held for Send later, not for the few seconds of undo send. */
export function isScheduledLater(item: OutboxItem, now = Date.now()): boolean {
  return item.state === "scheduled" && item.sendAt - now > SCHEDULED_AFTER_MS;
}
import { cx, useToast } from "../ui";

interface OutboxList {
  items: OutboxItem[];
}

/**
 * Messages held for undo send, as the server sees them. The list is read
 * again every second while something is waiting, and once when the page
 * loads, so a message sent just before a reload still shows its countdown.
 */
export function useOutbox() {
  const toast = useToast();
  const { mutate: globalMutate } = useSWRConfig();
  const { data, mutate } = useSWR<OutboxList>("/mailapi/outbox", fetcher, {
    revalidateOnFocus: true,
    // Every second while something is about to go; now and then while something waits for later.
    refreshInterval: (latest) =>
      latest?.items.some((i) => i.state === "sending" || (i.state === "scheduled" && !isScheduledLater(i))) ? 1000 : latest?.items.some((i) => i.state === "scheduled") ? 30_000 : 0,
  });
  const items = data?.items ?? [];
  const reported = useRef(new Set<string>());

  // A message that went out is reported once, then forgotten by the server.
  useEffect(() => {
    for (const item of data?.items ?? []) {
      if (item.state !== "sent" || reported.current.has(item.id)) continue;
      reported.current.add(item.id);
      if (item.savedToSent === false) toast("Message sent, but a copy could not be saved to Sent.", "error");
      else toast("Message sent.");
      void api("/mailapi/outbox", { method: "PATCH", body: { id: item.id, action: "dismiss" } }).catch(() => {});
      // Sent has a new message and the draft it came from is gone: show both.
      void globalMutate((key) => typeof key === "string" && (key === "/mailapi/folders" || key.startsWith("/mailapi/messages?") || key.startsWith("/mailapi/search?")));
    }
  }, [data, globalMutate, toast]);

  const add = useCallback((item: OutboxItem) => void mutate((d) => ({ items: [...(d?.items ?? []).filter((i) => i.id !== item.id), item] }), { revalidate: false }), [mutate]);
  const drop = useCallback((id: string) => void mutate((d) => ({ items: (d?.items ?? []).filter((i) => i.id !== id) }), { revalidate: false }), [mutate]);

  /** Cancels a held message. Resolves to its content, or null when it was put in Drafts instead. */
  const cancel = useCallback(
    async (id: string, keepAsDraft: boolean): Promise<RestoredCompose | null> => {
      try {
        const result = await api<{ restored?: RestoredCompose; savedToDrafts?: boolean }>("/mailapi/outbox", { method: "DELETE", body: { id, keep: keepAsDraft ? "draft" : undefined } });
        drop(id);
        return result.restored ?? null;
      } finally {
        void mutate();
      }
    },
    [drop, mutate],
  );

  const sendNow = useCallback(
    async (id: string) => {
      try {
        await api("/mailapi/outbox", { method: "PATCH", body: { id, action: "send-now" } });
      } catch (err) {
        toast(messageOf(err), "error");
      }
      void mutate();
    },
    [mutate, toast],
  );

  const dismiss = useCallback(
    (id: string) => {
      drop(id);
      void api("/mailapi/outbox", { method: "PATCH", body: { id, action: "dismiss" } }).catch(() => {});
    },
    [drop],
  );

  return { items, add, cancel, sendNow, dismiss };
}

function secondsLeft(sendAt: number, now: number): number {
  return Math.max(0, Math.ceil((sendAt - now) / 1000));
}

/** The bar at the bottom of the screen with each message still waiting to go out. */
export function OutboxTray({
  items,
  onUndo,
  onSendNow,
  onOpenFailed,
  onDismiss,
}: {
  items: OutboxItem[];
  onUndo: (item: OutboxItem) => void;
  onSendNow: (item: OutboxItem) => void;
  onOpenFailed: (item: OutboxItem) => void;
  onDismiss: (item: OutboxItem) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  // Messages scheduled for later live in the Scheduled view, not in this countdown.
  const shown = items.filter((i) => (i.state === "scheduled" && !isScheduledLater(i, now)) || i.state === "sending" || i.state === "failed");
  const counting = shown.some((i) => i.state === "scheduled");

  useEffect(() => {
    if (!counting) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [counting]);

  if (shown.length === 0) return null;
  return (
    <section aria-label="Messages being sent" className="pointer-events-none fixed bottom-24 left-3 right-3 z-[55] grid justify-items-start gap-2 md:bottom-6 md:left-6 md:right-auto">
      {shown.map((item) => {
        const left = secondsLeft(item.sendAt, now);
        const what = item.subject ? `"${item.subject}"` : "Your message";
        return (
          <div key={item.id} className="rise pointer-events-auto flex w-full max-w-md items-start gap-2.5 rounded-2xl bg-ink px-4 py-3 text-sm text-bg shadow-lift md:w-auto">
            {item.state === "failed" ? (
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-sun" aria-hidden />
            ) : item.state === "sending" || left === 0 ? (
              <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden />
            ) : (
              <Send className="mt-0.5 size-4 shrink-0 text-mint" aria-hidden />
            )}
            <p className="min-w-0 flex-1" role={item.state === "failed" ? "alert" : undefined}>
              {item.state === "failed" ? (
                <>
                  <span className="font-semibold">{what} was not sent.</span> <span className="opacity-80">{item.message}</span>
                </>
              ) : item.state === "sending" || left === 0 ? (
                <span>{item.subject ? `Sending "${item.subject}"…` : "Sending your message…"}</span>
              ) : (
                <>
                  <span>
                    Sending in <span className="tabular-nums">{left}</span> s
                  </span>
                  {item.to && <span className="block truncate text-xs opacity-70">To {item.to}</span>}
                </>
              )}
            </p>
            {item.state === "scheduled" && left > 0 && (
              <>
                <button type="button" onClick={() => onUndo(item)} aria-keyshortcuts="z" className="-my-0.5 shrink-0 rounded-full px-2 py-0.5 font-semibold underline underline-offset-2 hover:opacity-80">
                  Undo
                </button>
                <button type="button" onClick={() => onSendNow(item)} className="-my-0.5 shrink-0 rounded-full px-2 py-0.5 opacity-80 hover:opacity-100">
                  Send now
                </button>
              </>
            )}
            {item.state === "failed" && (
              <>
                <button type="button" onClick={() => onOpenFailed(item)} className="-my-0.5 shrink-0 rounded-full px-2 py-0.5 font-semibold underline underline-offset-2 hover:opacity-80">
                  Open
                </button>
                <button type="button" aria-label="Dismiss" onClick={() => onDismiss(item)} className={cx("-mr-1 ml-1 rounded-full p-0.5 opacity-70 hover:opacity-100")}>
                  <X className="size-3.5" aria-hidden />
                </button>
              </>
            )}
          </div>
        );
      })}
      <span className="sr-only" aria-live="polite">
        {shown.some((i) => i.state === "scheduled") ? "A message is waiting to be sent. Press Z or choose Undo to stop it." : ""}
      </span>
    </section>
  );
}

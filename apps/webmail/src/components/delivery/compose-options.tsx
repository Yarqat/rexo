"use client";

import { MailCheck } from "lucide-react";
import { useId } from "react";
import useSWR from "swr";
import { ApiError, fetcher } from "@/lib/client/api";
import type { DeliveryOptions } from "@/lib/shared/delivery";

export interface TrackingChoice {
  readReceipt: boolean;
  readSignal: boolean;
}

export const NO_TRACKING: TrackingChoice = { readReceipt: false, readSignal: false };

export function useDeliveryOptions(): DeliveryOptions | undefined {
  return useSWR<DeliveryOptions, ApiError>("/mailapi/delivery/options", fetcher, { revalidateOnFocus: false }).data;
}

/**
 * The two ways to hear back about a message, both off unless the person
 * ticks them. The "opened" signal is offered only when the administrator
 * allows it and only for formatted messages (it is an image).
 */
export function ComposeTrackingOptions({
  value,
  onChange,
  format,
  options,
}: {
  value: TrackingChoice;
  onChange: (value: TrackingChoice) => void;
  format: "html" | "text";
  options: DeliveryOptions | undefined;
}) {
  const receiptId = useId();
  const signalId = useId();
  return (
    <fieldset className="grid gap-2 border-t border-line px-4 py-2.5 text-sm">
      <legend className="sr-only">Hear back about this message</legend>
      <div className="flex items-start gap-2">
        <input id={receiptId} type="checkbox" className="mt-1 size-4 accent-[var(--brand)]" checked={value.readReceipt} onChange={(e) => onChange({ ...value, readReceipt: e.target.checked })} />
        <label htmlFor={receiptId} className="min-w-0">
          <span className="font-medium">Ask for a read receipt</span>
          <span className="block text-xs text-muted">Their mail app may ask them first, and many never send one.</span>
        </label>
      </div>
      {options?.readSignalAllowed && (
        <div className="flex items-start gap-2">
          <input
            id={signalId}
            type="checkbox"
            className="mt-1 size-4 accent-[var(--brand)]"
            checked={value.readSignal && format === "html"}
            disabled={format !== "html"}
            onChange={(e) => onChange({ ...value, readSignal: e.target.checked })}
          />
          <label htmlFor={signalId} className="min-w-0">
            <span className="font-medium">Tell me when it is opened (approximate)</span>
            <span className="block text-xs text-muted">
              {format === "html"
                ? "Adds a tiny invisible image. Many mail apps block images or open them on their own, so treat this as a rough guide."
                : "Only for formatted messages. Switch to rich text to use it."}
            </span>
          </label>
        </div>
      )}
    </fieldset>
  );
}

export function TrackingIcon({ active }: { active: boolean }) {
  return <MailCheck className={active ? "size-4 text-brand-text" : "size-4"} aria-hidden />;
}

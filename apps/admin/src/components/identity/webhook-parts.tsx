"use client";

import { CircleAlert, CirclePause, CircleCheck, TriangleAlert } from "lucide-react";
import { useId } from "react";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge, CopyValue, Notice, cx } from "@/components/ui";
import { api } from "@/lib/api";
import type { Webhook, WebhookDeliveryStatus } from "@/lib/api/types";
import { useQuery } from "@/lib/hooks";
import { DELIVERY_STATUS_LABEL, toggleEventType } from "@/lib/identity";

export function WebhookStatus({ webhook }: { webhook: Webhook }) {
  if (webhook.enabled) {
    return (
      <Badge tone="pass" icon={CircleCheck}>
        On
      </Badge>
    );
  }
  if (webhook.disabledReason) {
    return (
      <Badge tone="danger" icon={CircleAlert}>
        Turned off by Rexo
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" icon={CirclePause}>
      Off
    </Badge>
  );
}

export function DeliveryStatusBadge({ status }: { status: WebhookDeliveryStatus }) {
  const tone = status === "delivered" ? "pass" : status === "failed" ? "danger" : "warn";
  return <Badge tone={tone}>{DELIVERY_STATUS_LABEL[status]}</Badge>;
}

/** The signing secret, shown once with what to do with it. */
export function SecretOnce({ secret }: { secret: string }) {
  return (
    <div className="flex flex-col gap-4">
      <Notice tone="warn" icon={TriangleAlert} title="Copy the signing secret now">
        This is the only time it is shown. Your receiving program uses it to check that each request really comes from this server. If
        you lose it, make a new one.
      </Notice>
      <CopyValue label="Signing secret" value={secret} copyLabel="Copy the signing secret" />
      <p className="prose-body text-sm text-muted">
        Each request carries the header <code className="font-mono text-xs text-ink">X-Rexo-Signature</code>, an HMAC-SHA256 of the
        timestamp and the body made with this secret. The documentation shows how to check it.
      </p>
    </div>
  );
}

/** Tick boxes for the event types, loaded from the API. */
export function EventTypePicker({ value, onChange, error }: { value: string[]; onChange: (value: string[]) => void; error?: string }) {
  const id = useId();
  const types = useQuery("webhook-event-types", () => api.webhooks.eventTypes());
  return (
    <fieldset aria-describedby={error ? `${id}-error` : `${id}-hint`} className="min-w-0">
      <legend className="mb-1.5 block text-sm font-semibold">Events to send</legend>
      {types.error ? (
        <ErrorState error={types.error} onRetry={types.reload} compact />
      ) : types.loading || !types.data ? (
        <LoadingState label="Loading event types" compact />
      ) : (
        <div className={cx("max-h-64 overflow-y-auto rounded-xl border", error ? "border-danger" : "border-line-strong")}>
          <ul className="divide-y divide-line">
            {types.data.items.map((type) => {
              const checked = value.includes(type.type);
              return (
                <li key={type.type}>
                  <label className="flex cursor-pointer items-start gap-3 px-3.5 py-2.5 hover:bg-blush/60">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onChange(toggleEventType(value, type.type))}
                      className="mt-1 size-4 shrink-0 accent-[var(--brand)]"
                    />
                    <span className="min-w-0">
                      <span className="block break-all font-mono text-[0.8125rem]">{type.type === "*" ? "Every event" : type.type}</span>
                      <span className="block text-[0.8125rem] text-muted">{type.description}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : (
        <p id={`${id}-hint`} className="prose-body mt-1.5 text-sm text-muted">
          A name ending in .* covers every event of that kind, including ones added in later versions.
        </p>
      )}
    </fieldset>
  );
}

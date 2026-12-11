"use client";

import { CheckCheck, Clock, Settings2, XCircle } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, FormError, Switch, TextField, type Tone } from "@/components/ui";
import { api } from "@/lib/api";
import type { DeliveryEvent, DeliverySettings, RecipientState, TraceRecipientSummary } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { isOwner } from "@/lib/permissions";

const STATE: Record<RecipientState, { label: string; tone: Tone; icon: typeof CheckCheck }> = {
  delivered: { label: "Delivered", tone: "pass", icon: CheckCheck },
  deferred: { label: "Delayed", tone: "sun", icon: Clock },
  bounced: { label: "Bounced", tone: "danger", icon: XCircle },
};

export function stateLabel(recipient: Pick<TraceRecipientSummary, "state" | "local">): string {
  if (recipient.state === "delivered") return recipient.local ? "Delivered here" : "Delivered to their server";
  return STATE[recipient.state].label;
}

export function RecipientStateBadge({ recipient }: { recipient: Pick<TraceRecipientSummary, "state" | "local"> }) {
  const { tone, icon } = STATE[recipient.state];
  return (
    <Badge tone={tone} icon={icon}>
      {stateLabel(recipient)}
    </Badge>
  );
}

const EVENT_WORDS: Record<string, string> = { sent: "Delivered", deferred: "Delayed", bounced: "Bounced", expired: "Gave up" };

/** Every result for one recipient, oldest first, with the receiving server's own words. */
export function Timeline({ events }: { events: DeliveryEvent[] }) {
  return (
    <ol className="grid gap-3 border-l-2 border-line pl-4">
      {events.map((event) => (
        <li key={event.id} className="min-w-0">
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="font-semibold">{EVENT_WORDS[event.status] ?? event.status}</span>
            <time dateTime={event.at} className="nums text-muted">
              {formatDateTime(event.at)}
            </time>
            {event.dsn ? <span className="font-mono text-[0.8125rem] text-muted">code {event.dsn}</span> : null}
          </p>
          <p className="prose-body mt-0.5 text-sm">{event.reason}</p>
          {event.detail ? <p className="mt-1 break-words rounded-lg bg-blush px-2.5 py-1.5 font-mono text-[0.8125rem] text-ink/85">{event.detail}</p> : null}
          {event.relay && event.relay !== "none" ? <p className="mt-1 break-all text-xs text-muted">Handed to {event.relay}</p> : null}
        </li>
      ))}
    </ol>
  );
}

/** Owner only: how long results are kept and which kinds of tracking webmail offers. */
export function DeliverySettingsCard() {
  const me = useMe();
  const owner = isOwner(me.roles);
  const settings = useQuery(owner ? "delivery-settings" : null, () => api.delivery.settings());
  if (!owner || !settings.data) return null;
  return <SettingsForm key={JSON.stringify(settings.data)} initial={settings.data} onSaved={settings.reload} />;
}

function SettingsForm({ initial, onSaved }: { initial: DeliverySettings; onSaved: () => void }) {
  const toast = useToast();
  const [days, setDays] = useState(String(initial.retentionDays));
  const [signal, setSignal] = useState(initial.readSignalAllowed);
  const [clicks, setClicks] = useState(initial.clickTrackingAllowed);
  const save = useAction((input: { retentionDays: number; readSignalAllowed: boolean; clickTrackingAllowed: boolean }) => api.delivery.updateSettings(input));
  const parsed = Number(days);
  const daysError = Number.isInteger(parsed) && parsed >= 1 && parsed <= 365 ? undefined : "Enter a number of days from 1 to 365.";
  const changed = parsed !== initial.retentionDays || signal !== initial.readSignalAllowed || clicks !== initial.clickTrackingAllowed;

  return (
    <Card className="mt-6">
      <CardHeader title="Delivery status settings" description="These apply to the whole server." />
      <form
        className="grid gap-5 px-5 py-5"
        onSubmit={async (event) => {
          event.preventDefault();
          if (daysError) return;
          const result = await save.run({ retentionDays: parsed, readSignalAllowed: signal, clickTrackingAllowed: clicks });
          if (result.ok) {
            toast("Delivery status settings saved.");
            onSaved();
          }
        }}
      >
        <FormError error={save.error} known={["retentionDays", "readSignalAllowed", "clickTrackingAllowed"]} />
        <TextField
          label="Keep delivery results for"
          suffix="days"
          inputMode="numeric"
          value={days}
          onChange={setDays}
          error={daysError ?? save.error?.fields.retentionDays}
          hint="Older results, read receipts and tracking of opens and clicks are deleted automatically."
          className="max-w-xs"
        />
        <Switch
          label="Let people track when their messages are opened"
          description="An opt-in choice for each message in webmail, off unless ticked. It adds a tiny image to the message; many mail apps block it or fetch it on their own, so it is only a rough guide. Read receipts are not affected."
          checked={signal}
          onChange={setSignal}
        />
        <Switch
          label="Let people track clicks on links in their messages"
          description="An opt-in choice for each message in webmail, off unless ticked. Links in the copy that is sent go through this server first, which counts the click and then opens the page. Switched off, new messages are sent unchanged and clicks on earlier ones are no longer counted; the links keep working."
          checked={clicks}
          onChange={setClicks}
        />
        <div>
          <Button type="submit" icon={Settings2} busy={save.busy} disabled={!changed || Boolean(daysError)}>
            Save settings
          </Button>
        </div>
      </form>
    </Card>
  );
}

"use client";

import { Clock4, RefreshCw, Repeat2 } from "lucide-react";
import type { CampaignEstimate } from "@/lib/api/campaign-sending-types";
import type { CampaignInput } from "@/lib/api/campaigns-types";
import { browserZone, formatIn, LIMIT_TEXT, type SpeedMode, speedModeOf } from "@/lib/campaign-sending";
import { formatCount } from "@/lib/format";
import { Button, Notice, SelectField, Switch, TextField } from "../../ui";
import { ChoiceGroup, numberOrNull } from "./section";

export function SpeedFields({ value, onChange, errors }: { value: CampaignInput; onChange: (patch: CampaignInput) => void; errors: Partial<Record<string, string>> }) {
  const mode = speedModeOf(value);
  return (
    <>
      <ChoiceGroup<SpeedMode>
        legend="Speed"
        value={mode}
        onChange={(next) =>
          onChange(next === "fastest" ? { maxPerHour: null, spreadHours: null } : next === "per_hour" ? { maxPerHour: value.maxPerHour || 500, spreadHours: null } : { spreadHours: value.spreadHours || 6, maxPerHour: null })
        }
        options={[
          { value: "fastest", label: "As fast as allowed", description: "Within the daily limit, warm-up and each provider's pace." },
          { value: "per_hour", label: "At most so many an hour", description: "Gentler on your website when people click." },
          { value: "spread", label: "Spread over some hours", description: "Evenly, so replies and visits come in over time." },
        ]}
      />
      {mode === "per_hour" ? (
        <TextField
          label="Messages an hour, at most"
          type="number"
          inputMode="numeric"
          min={1}
          value={value.maxPerHour === null || value.maxPerHour === undefined ? "" : String(value.maxPerHour)}
          onChange={(text) => onChange({ maxPerHour: numberOrNull(text) })}
          error={errors.maxPerHour}
          hint="Counted over any 60 minutes. The sending domain's daily limit still applies."
          className="max-w-xs"
        />
      ) : null}
      {mode === "spread" ? (
        <TextField
          label="Spread over"
          type="number"
          inputMode="numeric"
          min={1}
          max={168}
          suffix="hours"
          value={value.spreadHours === null || value.spreadHours === undefined ? "" : String(value.spreadHours)}
          onChange={(text) => onChange({ spreadHours: numberOrNull(text) })}
          error={errors.spreadHours}
          hint="Rexo works out how many an hour that is from the number of recipients. The daily limit can still make it take longer."
          className="max-w-xs"
        />
      ) : null}
    </>
  );
}

/** "Should be done by ...", with what sets the pace. */
export function EstimatePanel({ estimate, busy, onRefresh, error }: { estimate: CampaignEstimate | null; busy: boolean; onRefresh: () => void; error?: string }) {
  const mine = browserZone();
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <Clock4 className="size-4 text-muted" aria-hidden /> Estimated finish
        </p>
        <Button variant="ghost" size="sm" icon={RefreshCw} busy={busy} onClick={onRefresh}>
          Work it out again
        </Button>
      </div>
      {error ? <p className="text-sm text-muted">{error}</p> : null}
      {estimate ? (
        <>
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-muted">Recipients</dt>
              <dd className="font-semibold tabular-nums">{formatCount(estimate.total)}</dd>
            </div>
            <div>
              <dt className="text-muted">Starts</dt>
              <dd className="font-semibold">{formatIn(estimate.startAt, mine)}</dd>
            </div>
            <div>
              <dt className="text-muted">Done by about</dt>
              <dd className="font-semibold">{estimate.finishAt ? formatIn(estimate.finishAt, mine) : "More than 60 days"}</dd>
            </div>
          </dl>
          <p className="prose-body text-sm text-muted">
            Times are in your time zone. Today&apos;s limit for the sending domain is {formatCount(estimate.todayCap)}
            {estimate.warmup ? " (warming up: it grows day by day while bounces and spam reports stay low)" : ""}, with {formatCount(estimate.sentToday)} used so far.
            {estimate.limits.length ? ` Paced by ${estimate.limits.map((l) => LIMIT_TEXT[l]).join(" and ")}.` : ""} This assumes nothing else uses the daily limit meanwhile.
          </p>
        </>
      ) : null}
    </div>
  );
}

export function ResendFields({ value, onChange, error }: { value: CampaignInput; onChange: (patch: CampaignInput) => void; error?: string }) {
  const resend = value.resend ?? { enabled: false, afterDays: 3, subject: "" };
  const set = (patch: Partial<typeof resend>) => onChange({ resend: { ...resend, ...patch } });
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-line p-4">
      <Switch
        label="Send again to people who did not open"
        description="A few days after sending finishes, Rexo sends the same message (with another subject if you like) to everyone it reached who shows no open or click. It gets its own small report."
        checked={resend.enabled}
        onChange={(enabled) => set({ enabled })}
      />
      {resend.enabled ? (
        <>
          <div className="grid gap-5 sm:grid-cols-[12rem_1fr]">
            <SelectField
              label="After"
              value={String(resend.afterDays ?? 3)}
              onChange={(days) => set({ afterDays: Number(days) })}
              options={Array.from({ length: 14 }, (_v, i) => ({ value: String(i + 1), label: i === 0 ? "1 day" : `${i + 1} days` }))}
            />
            <TextField
              label="Subject for the resend"
              optional
              value={resend.subject ?? ""}
              onChange={(subject) => set({ subject })}
              placeholder="The same subject (or the winning one)"
            />
          </div>
          <Notice tone="neutral" icon={Repeat2}>
            Opens are only an estimate: some mail apps block the image that counts them, so a few people who did read it will get it again. Unsubscribes,
            bounces, spam reports, the suppression list and the frequency cap all apply as to any campaign; this campaign itself does not count against the cap.
          </Notice>
        </>
      ) : null}
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

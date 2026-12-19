"use client";

import { CalendarClock, Globe2 } from "lucide-react";
import { useMemo } from "react";
import type { CampaignInput } from "@/lib/api/campaigns-types";
import { browserZone, formatIn, localWindow, timeZones, zonedToUtc } from "@/lib/campaign-sending";
import { Notice, SelectField, TextField } from "../../ui";
import { ChoiceGroup } from "./section";

export type ScheduleMode = "now" | "at" | "local";

export function scheduleModeOf(value: CampaignInput): ScheduleMode {
  if (value.localDelivery) return "local";
  return value.sendAtLocal ? "at" : "now";
}

/** A time zone picker with every zone the browser knows. */
export function TimeZoneField({ label, value, onChange, hint, error }: { label: string; value: string; onChange: (zone: string) => void; hint?: React.ReactNode; error?: string }) {
  const zones = useMemo(() => {
    const all = timeZones();
    return all.includes(value) || !value ? all : [value, ...all];
  }, [value]);
  return <SelectField label={label} value={value} onChange={onChange} options={zones.map((z) => ({ value: z, label: z.replace(/_/g, " ") }))} hint={hint} error={error} />;
}

/**
 * When the campaign goes out: when you press send, at a date and time in a
 * chosen zone (also shown in your own), or at that time in each person's
 * own zone.
 */
export function ScheduleFields({
  value,
  onChange,
  errors,
  quietHours,
  scheduledAt,
}: {
  value: CampaignInput;
  onChange: (patch: CampaignInput) => void;
  errors: Partial<Record<string, string>>;
  /** "21:00–08:00" when the organisation has quiet hours. */
  quietHours: string | null;
  scheduledAt: string | null;
}) {
  const mode = scheduleModeOf(value);
  const zone = value.timeZone || "UTC";
  const mine = browserZone();
  const at = value.sendAtLocal ? zonedToUtc(value.sendAtLocal, zone) : null;
  const window = mode === "local" && value.sendAtLocal ? localWindow(value.sendAtLocal) : null;
  return (
    <>
      {scheduledAt ? (
        <Notice tone="sky" icon={CalendarClock} title={`Scheduled to start ${formatIn(scheduledAt, mine)} (your time)`}>
          Change the time below and send again from Check and send to move it, or cancel the campaign at the top of the page.
        </Notice>
      ) : null}
      <ChoiceGroup<ScheduleMode>
        legend="When"
        value={mode}
        onChange={(next) =>
          onChange(
            next === "now"
              ? { sendAtLocal: "", localDelivery: false }
              : { localDelivery: next === "local", sendAtLocal: value.sendAtLocal || "" },
          )
        }
        options={[
          { value: "now", label: "When I press send", description: "Starts straight after the final check." },
          { value: "at", label: "At a date and time", description: "In the time zone you choose." },
          { value: "local", label: "In each person's time zone", description: "Everyone gets it at the same local time." },
        ]}
        hint={errors.localDelivery ? <span className="text-danger">{errors.localDelivery}</span> : undefined}
      />
      {mode !== "now" ? (
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField
            label={mode === "local" ? "Local date and time" : "Date and time"}
            type="datetime-local"
            value={value.sendAtLocal ?? ""}
            onChange={(sendAtLocal) => onChange({ sendAtLocal })}
            error={errors.sendAtLocal}
            hint={
              mode === "at" && at
                ? zone === mine
                  ? `That is your own time zone.`
                  : `In your time zone (${mine.replace(/_/g, " ")}): ${formatIn(at, mine)}.`
                : undefined
            }
          />
          <TimeZoneField
            label={mode === "local" ? "For people without a known time zone" : "Time zone"}
            value={zone}
            onChange={(timeZone) => onChange({ timeZone })}
            error={errors.timeZone}
            hint={mode === "local" ? "People who signed up on your form usually have one; others get the time in this zone." : undefined}
          />
        </div>
      ) : (
        <TimeZoneField
          label="Campaign time zone"
          value={zone}
          onChange={(timeZone) => onChange({ timeZone })}
          error={errors.timeZone}
          hint={quietHours ? `Quiet hours (${quietHours}) are counted in this zone.` : "Used for quiet hours and for the times shown in reports."}
        />
      )}
      {mode === "local" ? (
        <Notice tone="brand" icon={Globe2} title="Sending is spread over about 26 hours">
          Each person gets it at {value.sendAtLocal ? value.sendAtLocal.slice(11) : "the chosen time"} where they live. Sending starts where the day begins first
          (UTC+14) and ends where it begins last (UTC−12)
          {window ? `: from ${formatIn(window.first, mine)} to ${formatIn(window.last, mine)} in your time` : ""}. People where that time has already passed when sending starts
          get it at once, so schedule at least a day ahead. Time zones come from the sign-up form&apos;s optional script, an import column called timezone, or the
          API.
          {quietHours
            ? ` Quiet hours (${quietHours}) apply where each person lives: if the chosen time falls inside them, people get it when they end, in their own time zone.`
            : ""}{" "}
          A subject-line test cannot be used with this.
        </Notice>
      ) : null}
    </>
  );
}

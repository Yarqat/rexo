"use client";

import { AlarmClock, CalendarClock, Coffee, Moon, Sun, Sunrise } from "lucide-react";
import { useState } from "react";
import { scheduleProblem, snoozePresets, toLocalInput, whenLabel, type TimePreset } from "@/lib/client/schedule";
import { Button, cx, InlineError, inputClass, Popover } from "./ui";

const ICONS: Record<string, typeof Sun> = { later: Coffee, tomorrow: Sunrise, weekend: Sun, week: CalendarClock };

/**
 * Choose when a message comes back. Presets first; "Pick a date and time"
 * opens a field in place, so the menu never turns into a second dialog.
 */
export function TimePicker({
  presets,
  heading,
  pickLabel,
  confirmLabel,
  kind,
  onPick,
  footer,
}: {
  presets: TimePreset[];
  heading: string;
  pickLabel: string;
  confirmLabel: string;
  kind: "send" | "snooze";
  onPick: (at: Date) => void;
  footer?: React.ReactNode;
}) {
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState(() => toLocalInput(new Date(Date.now() + 24 * 3_600_000)));
  const [error, setError] = useState("");

  if (custom) {
    return (
      <form
        className="grid gap-3 p-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          const when = new Date(value);
          const problem = scheduleProblem(when, new Date(), kind);
          if (problem) return setError(problem);
          onPick(when);
        }}
      >
        <label className="grid gap-1.5 text-sm font-semibold">
          {pickLabel}
          <input data-autofocus type="datetime-local" value={value} min={toLocalInput(new Date())} onChange={(e) => setValue(e.target.value)} className={cx(inputClass, "font-normal")} />
        </label>
        <InlineError>{error}</InlineError>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="h-9" onClick={() => setCustom(false)}>
            Back
          </Button>
          <Button variant="primary" type="submit" className="h-9">
            {confirmLabel}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="grid gap-0.5">
      <p className="px-2.5 pb-1 pt-1 text-xs font-semibold text-muted">{heading}</p>
      {presets.map((p) => {
        const Icon = ICONS[p.id] ?? (p.id === "afternoon" ? Sun : p.id === "monday" ? CalendarClock : Moon);
        return (
          <button key={p.id} type="button" onClick={() => onPick(p.at)} className="flex items-center gap-3 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-blush">
            <Icon className="size-4 shrink-0 text-sun-ink" aria-hidden />
            <span className="flex-1">{p.label}</span>
            <span className="text-xs tabular-nums text-muted">{whenLabel(p.at).replace(/^(Today|Tomorrow), /, "")}</span>
          </button>
        );
      })}
      <button type="button" onClick={() => setCustom(true)} className="flex items-center gap-3 rounded-xl border-t border-line px-2.5 py-2 text-left text-sm hover:bg-blush">
        <CalendarClock className="size-4 shrink-0 text-muted" aria-hidden />
        <span className="flex-1">Pick a date and time</span>
      </button>
      {footer}
    </div>
  );
}

/** The snooze button and its menu. */
export function SnoozeMenu({
  onSnooze,
  disabled,
  align = "right",
  up,
  trigger,
  open,
  onOpenChange,
}: {
  onSnooze: (until: Date) => void;
  disabled?: boolean;
  align?: "left" | "right";
  up?: boolean;
  trigger?: Parameters<typeof Popover>[0]["trigger"];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  if (disabled) return null;
  return (
    <Popover label="Snooze" icon={<AlarmClock className="size-4" aria-hidden />} align={align} up={up} width="w-72" trigger={trigger} open={open} onOpenChange={onOpenChange}>
      {(close) => (
        <TimePicker
          // Worked out when the menu opens, so "Later today" is right however long the page has been open.
          presets={snoozePresets()}
          heading="Snooze until"
          pickLabel="Bring it back on"
          confirmLabel="Snooze"
          kind="snooze"
          onPick={(at) => {
            close();
            onSnooze(at);
          }}
        />
      )}
    </Popover>
  );
}

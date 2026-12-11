"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import type { CalendarInfo } from "@/lib/shared/workspace";
import { DEFAULT_CALENDAR_COLORS } from "@/lib/shared/workspace";
import { Button, cx, Field, InlineError, inputClass, Modal } from "../ui";

const COLOR_NAMES: Record<string, string> = {
  "#2f5bea": "Blue",
  "#0f9d74": "Green",
  "#d9480f": "Orange",
  "#ae3ec9": "Purple",
  "#e8a400": "Yellow",
  "#0c8599": "Teal",
  "#e03170": "Pink",
  "#5c6370": "Grey",
};

/** Creates a calendar, or renames and recolours one. */
export function CalendarDialog({
  open,
  calendar,
  used,
  onClose,
  onSaved,
}: {
  open: boolean;
  calendar: CalendarInfo | null;
  used: string[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(calendar?.name ?? "");
  const [color, setColor] = useState(calendar?.color ?? DEFAULT_CALENDAR_COLORS.find((c) => !used.includes(c)) ?? DEFAULT_CALENDAR_COLORS[1]!);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const colors = calendar && !DEFAULT_CALENDAR_COLORS.includes(calendar.color) ? [...DEFAULT_CALENDAR_COLORS, calendar.color] : DEFAULT_CALENDAR_COLORS;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (calendar) {
        await api("/mailapi/workspace/calendars", { method: "PATCH", body: { id: calendar.id, name, color } });
        onSaved("Calendar saved.");
      } else {
        await api("/mailapi/workspace/calendars", { method: "POST", body: { name, color } });
        onSaved(`${name.trim()} created.`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={calendar ? "Calendar settings" : "New calendar"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="calendar-form" busy={busy}>
            {calendar ? "Save" : "Create calendar"}
          </Button>
        </>
      }
    >
      <form id="calendar-form" onSubmit={submit} className="grid gap-4">
        <Field label="Name" error={error?.fields.name}>
          {(p) => <input {...p} value={name} maxLength={100} required autoFocus onChange={(e) => setName(e.target.value)} className={inputClass} placeholder="For example: Work" />}
        </Field>
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-sm font-semibold">Colour</legend>
          <div className="flex flex-wrap gap-2">
            {colors.map((c) => (
              <label key={c} className="relative cursor-pointer" title={COLOR_NAMES[c] ?? c}>
                <input type="radio" name="calendar-color" value={c} checked={color === c} onChange={() => setColor(c)} className="peer sr-only" />
                <span className={cx("grid size-9 place-items-center rounded-full ring-offset-2 ring-offset-surface peer-focus-visible:ring-2 peer-focus-visible:ring-brand")} style={{ background: c }}>
                  {color === c && <Check className="size-4 text-white" aria-hidden />}
                </span>
                <span className="sr-only">{COLOR_NAMES[c] ?? c}</span>
              </label>
            ))}
          </div>
          <InlineError>{error?.fields.color}</InlineError>
        </fieldset>
        {error && Object.keys(error.fields).length === 0 && <InlineError>{error.message}</InlineError>}
      </form>
    </Modal>
  );
}

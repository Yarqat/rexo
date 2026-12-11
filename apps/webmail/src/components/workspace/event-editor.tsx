"use client";

import { Bell, Clock, MapPin, Repeat, Trash2, Users, X } from "lucide-react";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf } from "@/lib/client/api";
import { formatDay, pad, timeZones } from "@/lib/client/dates";
import type { Attendee, CalendarInfo, EventDetail, EventInput, Frequency, PartStat, Person, Recurrence, Weekday } from "@/lib/shared/workspace";
import { describeRecurrence, WEEKDAYS } from "@/lib/shared/workspace";
import { Button, cx, ErrorState, Field, IconButton, InlineError, inputClass, Modal, Spinner } from "../ui";

export type EditorRequest = { mode: "new"; day: string; startMinutes: number; calendarId: string } | { mode: "edit"; calendarId: string; name: string };

const REMINDER_CHOICES: Array<[number, string]> = [
  [0, "At the start"],
  [5, "5 minutes before"],
  [10, "10 minutes before"],
  [15, "15 minutes before"],
  [30, "30 minutes before"],
  [60, "1 hour before"],
  [120, "2 hours before"],
  [1440, "1 day before"],
  [2880, "2 days before"],
  [10080, "1 week before"],
];

const DAY_LABELS: Record<Weekday, string> = { MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat", SU: "Sun" };
const DAY_NAMES: Record<Weekday, string> = { MO: "Monday", TU: "Tuesday", WE: "Wednesday", TH: "Thursday", FR: "Friday", SA: "Saturday", SU: "Sunday" };
const ORDINAL_WORDS: Record<string, string> = { "1": "first", "2": "second", "3": "third", "4": "fourth", "-1": "last" };
const ANSWERS: Record<PartStat, string> = { "NEEDS-ACTION": "Not answered", ACCEPTED: "Going", TENTATIVE: "Maybe", DECLINED: "Not going", DELEGATED: "Passed on" };

interface Form {
  calendarId: string;
  summary: string;
  location: string;
  description: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  timeZone: string;
  repeat: "none" | Frequency | "custom";
  interval: number;
  byDay: Weekday[];
  monthly: "date" | "weekday";
  ends: "never" | "count" | "until";
  count: number;
  until: string;
  reminders: number[];
  attendees: Attendee[];
  notify: boolean;
}

function wallMs(date: string, time: string): number {
  return Date.parse(`${date}T${time || "00:00"}:00Z`);
}

function fromWallMs(ms: number): { date: string; time: string } {
  const iso = new Date(ms).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

function weekdayOf(date: string): Weekday {
  return WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7]!;
}

/** "2TU" for the second Tuesday; a fifth weekday becomes "-1TU", the last one, which every month has. */
function nthWeekday(date: string): string {
  const nth = Math.ceil(new Date(`${date}T00:00:00Z`).getUTCDate() / 7);
  return `${nth >= 5 ? -1 : nth}${weekdayOf(date)}`;
}

function newForm(req: Extract<EditorRequest, { mode: "new" }>, zone: string): Form {
  const startTime = `${pad(Math.floor(req.startMinutes / 60))}:${pad(req.startMinutes % 60)}`;
  const end = fromWallMs(wallMs(req.day, startTime) + 60 * 60_000);
  return {
    calendarId: req.calendarId,
    summary: "",
    location: "",
    description: "",
    allDay: false,
    startDate: req.day,
    startTime,
    endDate: end.date,
    endTime: end.time,
    timeZone: zone,
    repeat: "none",
    interval: 1,
    byDay: [weekdayOf(req.day)],
    monthly: "date",
    ends: "never",
    count: 10,
    until: "",
    reminders: [15],
    attendees: [],
    notify: true,
  };
}

function formFrom(d: EventDetail): Form {
  const [startDate, startTime = "09:00"] = d.start.split("T") as [string, string?];
  const [endDate, endTime = "10:00"] = d.end.split("T") as [string, string?];
  const r = d.recurrence;
  return {
    calendarId: d.calendarId,
    summary: d.summary,
    location: d.location,
    description: d.description,
    allDay: d.allDay,
    startDate,
    startTime,
    endDate,
    endTime,
    timeZone: d.timeZone,
    repeat: !r ? "none" : r.custom ? "custom" : r.freq,
    interval: r?.interval ?? 1,
    byDay: r?.freq === "WEEKLY" && r.byDay.length > 0 ? (r.byDay as Weekday[]) : [weekdayOf(startDate)],
    monthly: r?.freq === "MONTHLY" && r.byDay.length === 1 ? "weekday" : "date",
    ends: r?.count ? "count" : r?.until ? "until" : "never",
    count: r?.count ?? 10,
    until: r?.until ?? "",
    reminders: d.reminders,
    attendees: d.attendees.filter((a) => a.email !== d.organizer?.email),
    notify: true,
  };
}

function toInput(f: Form, original: EventDetail | null): EventInput {
  let recurrence: Recurrence | null = null;
  if (f.repeat === "custom" && original?.recurrence) recurrence = original.recurrence;
  else if (f.repeat !== "none" && f.repeat !== "custom") {
    recurrence = {
      freq: f.repeat,
      interval: Math.max(1, Math.floor(f.interval) || 1),
      byDay: f.repeat === "WEEKLY" ? f.byDay : f.repeat === "MONTHLY" && f.monthly === "weekday" ? [nthWeekday(f.startDate)] : [],
      count: f.ends === "count" ? Math.max(1, Math.floor(f.count) || 1) : null,
      until: f.ends === "until" && f.until ? f.until : null,
      custom: false,
    };
  }
  return {
    calendarId: f.calendarId,
    summary: f.summary,
    location: f.location,
    description: f.description,
    allDay: f.allDay,
    start: f.allDay ? f.startDate : `${f.startDate}T${f.startTime}`,
    end: f.allDay ? f.endDate : `${f.endDate}T${f.endTime}`,
    timeZone: f.timeZone,
    recurrence,
    reminders: f.reminders,
    attendees: f.attendees.map(({ email, name }) => ({ email, name })),
    notify: f.notify,
  };
}

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

/** Splits typed or pasted guests: "Bo <bo@example.com>, cy@example.net". */
function parseGuests(text: string): { people: Person[]; bad: string[] } {
  const people: Person[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[,;\n]+/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(.*?)\s*<([^>]+)>$/.exec(part);
    const email = (m ? m[2]! : part).trim().toLowerCase();
    const name = m ? m[1]!.replace(/^"|"$/g, "").trim() : "";
    if (EMAIL.test(email)) people.push({ email, name });
    else bad.push(part);
  }
  return { people, bad };
}

export function EventEditor({
  request,
  calendars,
  zone,
  me,
  onClose,
  onChanged,
}: {
  request: EditorRequest;
  calendars: CalendarInfo[];
  zone: string;
  me: string;
  onClose: () => void;
  onChanged: (message: string, tone?: "info" | "error") => void;
}) {
  const key = request.mode === "edit" ? `/mailapi/workspace/event?calendar=${encodeURIComponent(request.calendarId)}&name=${encodeURIComponent(request.name)}&tz=${encodeURIComponent(zone)}` : null;
  const detail = useSWR<EventDetail, ApiError>(key, fetcher, { revalidateOnFocus: false, revalidateIfStale: false });

  if (request.mode === "edit" && !detail.data) {
    return (
      <Modal open onClose={onClose} title="Event" wide>
        {detail.error ? <ErrorState message={detail.error.message} onRetry={() => void detail.mutate()} /> : <div className="grid place-items-center py-10"><Spinner label="Opening event" /></div>}
      </Modal>
    );
  }
  return (
    <EditorForm
      original={detail.data ?? null}
      initial={detail.data ? formFrom(detail.data) : newForm(request as Extract<EditorRequest, { mode: "new" }>, zone)}
      calendars={calendars}
      me={me}
      onClose={onClose}
      onChanged={onChanged}
    />
  );
}

function EditorForm({
  original,
  initial,
  calendars,
  me,
  onClose,
  onChanged,
}: {
  original: EventDetail | null;
  initial: Form;
  calendars: CalendarInfo[];
  me: string;
  onClose: () => void;
  onChanged: (message: string, tone?: "info" | "error") => void;
}) {
  const [form, setForm] = useState<Form>(initial);
  const [guestText, setGuestText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [guestError, setGuestError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteNotify, setDeleteNotify] = useState(true);
  const zones = useMemo(() => {
    const list = timeZones();
    return list.includes(initial.timeZone) ? list : [initial.timeZone, ...list];
  }, [initial.timeZone]);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const isOrganizer = original ? original.isOrganizer : true;
  const organizer = original?.organizer;
  const hasGuests = form.attendees.length > 0;
  const editing = original !== null;

  // Moving the start keeps the length of the event.
  const moveStart = (date: string, time: string) => {
    const length = wallMs(form.endDate, form.allDay ? "00:00" : form.endTime) - wallMs(form.startDate, form.allDay ? "00:00" : form.startTime);
    const end = fromWallMs(wallMs(date, form.allDay ? "00:00" : time) + Math.max(0, length));
    set({ startDate: date, startTime: time, endDate: end.date, endTime: form.allDay ? form.endTime : end.time });
  };

  const addGuests = (): Attendee[] | null => {
    const { people, bad } = parseGuests(guestText);
    if (bad.length > 0) {
      setGuestError(`${bad.length === 1 ? "This is not a valid address" : "These are not valid addresses"}: ${bad.slice(0, 3).join(", ")}`);
      return null;
    }
    setGuestError("");
    const merged = [...form.attendees];
    for (const p of people) {
      if (p.email === me.toLowerCase() || merged.some((a) => a.email === p.email)) continue;
      merged.push({ ...p, partstat: "NEEDS-ACTION" });
    }
    set({ attendees: merged });
    setGuestText("");
    return merged;
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    let attendees = form.attendees;
    if (guestText.trim()) {
      const merged = addGuests();
      if (!merged) return;
      attendees = merged;
    }
    setBusy(true);
    setError(null);
    try {
      const input = toInput({ ...form, attendees }, original);
      const tz = encodeURIComponent(form.timeZone);
      const result = original
        ? await api<{ notifyFailed: number }>(`/mailapi/workspace/event?tz=${tz}`, { method: "PUT", body: { ...input, target: { calendarId: original.calendarId, name: original.name, etag: original.etag } } })
        : await api<{ notifyFailed: number }>(`/mailapi/workspace/event?tz=${tz}`, { method: "POST", body: input });
      const sent = isOrganizer && input.notify && attendees.length > 0;
      if (result.notifyFailed > 0) onChanged(`Event saved, but the email to ${result.notifyFailed === 1 ? "one guest" : `${result.notifyFailed} guests`} could not be sent. Try saving again later.`, "error");
      else onChanged(sent ? (editing ? "Event saved and guests updated." : "Event saved and invitations sent.") : "Event saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!original) return;
    setBusy(true);
    try {
      const q = new URLSearchParams({ calendar: original.calendarId, name: original.name, etag: original.etag, notify: deleteNotify ? "1" : "0" });
      const result = await api<{ notifyFailed: number }>(`/mailapi/workspace/event?${q.toString()}`, { method: "DELETE" });
      onChanged(result.notifyFailed > 0 ? "Event deleted, but the email about it could not be sent." : "Event deleted.", result.notifyFailed > 0 ? "error" : "info");
    } catch (err) {
      setConfirmDelete(false);
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", messageOf(err)));
    } finally {
      setBusy(false);
    }
  }

  const repeatPreview: Recurrence | null =
    form.repeat === "none" ? null : form.repeat === "custom" ? (original?.recurrence ?? null) : toInput(form, original).recurrence;
  const fields = error?.fields ?? {};
  const deleteAsks = original && ((isOrganizer && original.attendees.length > 0) || (!isOrganizer && original.attendees.some((a) => a.email === me.toLowerCase() && a.partstat !== "DECLINED")));

  if (confirmDelete && original) {
    return (
      <Modal
        open
        onClose={() => setConfirmDelete(false)}
        title="Delete this event?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Keep it
            </Button>
            <Button variant="danger" busy={busy} onClick={() => void remove()}>
              Delete event
            </Button>
          </>
        }
      >
        <div className="prose-body grid gap-3 text-sm text-muted">
          <p>
            {original.recurrence ? "Every date of this repeating event is deleted" : "The event is deleted"} from this calendar and from every device that syncs it.
          </p>
          {deleteAsks && (
            <label className="flex items-start gap-2 text-ink">
              <input type="checkbox" checked={deleteNotify} onChange={(e) => setDeleteNotify(e.target.checked)} className="mt-1" />
              <span>{isOrganizer ? "Email the guests that it is cancelled" : `Tell ${organizer?.name || organizer?.email || "the organiser"} you are not coming`}</span>
            </label>
          )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={editing ? "Edit event" : "New event"}
      footer={
        <>
          {editing && (
            <Button variant="ghost" className="mr-auto text-[var(--danger)]" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="size-4" aria-hidden /> Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="event-form" busy={busy}>
            {isOrganizer && form.notify && hasGuests ? (editing ? "Save and update guests" : "Save and invite") : "Save"}
          </Button>
        </>
      }
    >
      <form id="event-form" onSubmit={save} className="grid gap-5">
        <Field label="Title" error={fields.summary}>
          {(p) => <input {...p} value={form.summary} maxLength={500} autoFocus={!editing} onChange={(e) => set({ summary: e.target.value })} className={cx(inputClass, "text-base")} placeholder="What is happening?" />}
        </Field>

        {!isOrganizer && organizer && (
          <p className="rounded-xl bg-blush px-3 py-2 text-sm text-muted">
            {organizer.name || organizer.email} organised this event. Changes you make here stay in your calendar; a new update from them replaces them.
          </p>
        )}

        <section className="grid gap-3" aria-labelledby="ev-when">
          <h3 id="ev-when" className="flex items-center gap-2 text-sm font-semibold">
            <Clock className="size-4 text-muted" aria-hidden /> When
          </h3>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.allDay} onChange={(e) => set({ allDay: e.target.checked })} />
            All day
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <span className="text-xs font-semibold text-muted">{form.allDay ? "First day" : "Starts"}</span>
              <div className="flex gap-2">
                <input type="date" aria-label="Start date" required value={form.startDate} onChange={(e) => e.target.value && moveStart(e.target.value, form.startTime)} className={inputClass} />
                {!form.allDay && <input type="time" aria-label="Start time" required value={form.startTime} onChange={(e) => e.target.value && moveStart(form.startDate, e.target.value)} className={cx(inputClass, "w-32 shrink-0")} />}
              </div>
              <InlineError>{fields.start}</InlineError>
            </div>
            <div className="grid gap-1.5">
              <span className="text-xs font-semibold text-muted">{form.allDay ? "Last day" : "Ends"}</span>
              <div className="flex gap-2">
                <input type="date" aria-label="End date" required value={form.endDate} min={form.startDate} onChange={(e) => set({ endDate: e.target.value })} className={inputClass} />
                {!form.allDay && <input type="time" aria-label="End time" required value={form.endTime} onChange={(e) => set({ endTime: e.target.value })} className={cx(inputClass, "w-32 shrink-0")} />}
              </div>
              <InlineError>{fields.end}</InlineError>
            </div>
          </div>
          {!form.allDay && (
            <Field label="Time zone" error={fields.timeZone}>
              {(p) => (
                <select {...p} value={form.timeZone} onChange={(e) => set({ timeZone: e.target.value })} className={inputClass}>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
        </section>

        <section className="grid gap-3" aria-labelledby="ev-repeat">
          <h3 id="ev-repeat" className="flex items-center gap-2 text-sm font-semibold">
            <Repeat className="size-4 text-muted" aria-hidden /> Repeat
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="How often"
              value={form.repeat}
              onChange={(e) => set({ repeat: e.target.value as Form["repeat"] })}
              className={cx(inputClass, "w-auto")}
            >
              <option value="none">Does not repeat</option>
              <option value="DAILY">Daily</option>
              <option value="WEEKLY">Weekly</option>
              <option value="MONTHLY">Monthly</option>
              <option value="YEARLY">Yearly</option>
              {original?.recurrence?.custom && <option value="custom">As set up in another app</option>}
            </select>
            {form.repeat !== "none" && form.repeat !== "custom" && (
              <label className="flex items-center gap-2 text-sm">
                every
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={form.interval}
                  onChange={(e) => set({ interval: Number(e.target.value) })}
                  className={cx(inputClass, "w-20")}
                  aria-label="Repeat every"
                />
                {({ DAILY: "days", WEEKLY: "weeks", MONTHLY: "months", YEARLY: "years" } as const)[form.repeat]}
              </label>
            )}
          </div>
          {form.repeat === "WEEKLY" && (
            <fieldset className="flex flex-wrap gap-1.5">
              <legend className="sr-only">On these days</legend>
              {WEEKDAYS.map((d) => {
                const on = form.byDay.includes(d);
                return (
                  <label key={d} className={cx("cursor-pointer rounded-full border px-3 py-1.5 text-xs font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand", on ? "border-brand bg-brand-tint text-brand-text" : "border-line-strong text-muted")}>
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={on}
                      onChange={() => {
                        const next = on ? form.byDay.filter((x) => x !== d) : [...form.byDay, d];
                        set({ byDay: next.length > 0 ? next : [weekdayOf(form.startDate)] });
                      }}
                    />
                    <span aria-hidden>{DAY_LABELS[d]}</span>
                    <span className="sr-only">{DAY_NAMES[d]}</span>
                  </label>
                );
              })}
            </fieldset>
          )}
          {form.repeat === "MONTHLY" && (
            <select aria-label="Which day of the month" value={form.monthly} onChange={(e) => set({ monthly: e.target.value as Form["monthly"] })} className={cx(inputClass, "w-auto")}>
              <option value="date">On day {Number(form.startDate.slice(8))}</option>
              <option value="weekday">
                On the {ORDINAL_WORDS[nthWeekday(form.startDate).replace(/[A-Z]+$/, "")] ?? "last"} {DAY_NAMES[weekdayOf(form.startDate)]}
              </option>
            </select>
          )}
          {form.repeat !== "none" && form.repeat !== "custom" && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <select aria-label="Ends" value={form.ends} onChange={(e) => set({ ends: e.target.value as Form["ends"] })} className={cx(inputClass, "w-auto")}>
                <option value="never">Never ends</option>
                <option value="count">Ends after</option>
                <option value="until">Ends on</option>
              </select>
              {form.ends === "count" && (
                <label className="flex items-center gap-2">
                  <input type="number" min={1} max={999} value={form.count} onChange={(e) => set({ count: Number(e.target.value) })} className={cx(inputClass, "w-20")} aria-label="Number of times" />
                  times
                </label>
              )}
              {form.ends === "until" && <input type="date" aria-label="Last date" min={form.startDate} value={form.until} required onChange={(e) => set({ until: e.target.value })} className={cx(inputClass, "w-auto")} />}
            </div>
          )}
          {repeatPreview && (
            <p className="text-xs text-muted">
              {describeRecurrence(repeatPreview, (d) => formatDay(d, { day: "numeric", month: "long", year: "numeric" }))}. Changes apply to every date.
            </p>
          )}
          <InlineError>{fields.recurrence}</InlineError>
        </section>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Calendar">
            {(p) => (
              <select {...p} value={form.calendarId} onChange={(e) => set({ calendarId: e.target.value })} className={inputClass}>
                {calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Location">
            {(p) => (
              <div className="relative">
                <MapPin className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
                <input {...p} value={form.location} maxLength={1000} onChange={(e) => set({ location: e.target.value })} className={cx(inputClass, "pl-9")} placeholder="Address or meeting link" />
              </div>
            )}
          </Field>
        </div>

        <section className="grid gap-2" aria-labelledby="ev-reminders">
          <h3 id="ev-reminders" className="flex items-center gap-2 text-sm font-semibold">
            <Bell className="size-4 text-muted" aria-hidden /> Reminders
          </h3>
          <p className="text-xs text-muted">Shown by your phone and desktop calendar apps.</p>
          <ul className="grid gap-2">
            {form.reminders.map((m, i) => (
              <li key={i} className="flex items-center gap-2">
                <select
                  aria-label={`Reminder ${i + 1}`}
                  value={m}
                  onChange={(e) => set({ reminders: form.reminders.map((x, j) => (j === i ? Number(e.target.value) : x)) })}
                  className={cx(inputClass, "w-auto")}
                >
                  {(REMINDER_CHOICES.some(([v]) => v === m) ? REMINDER_CHOICES : [...REMINDER_CHOICES, [m, `${m} minutes before`] as [number, string]]).map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
                <IconButton label={`Remove reminder ${i + 1}`} onClick={() => set({ reminders: form.reminders.filter((_, j) => j !== i) })}>
                  <X className="size-4" aria-hidden />
                </IconButton>
              </li>
            ))}
          </ul>
          {form.reminders.length < 3 && (
            <button
              type="button"
              className="justify-self-start text-sm font-semibold text-brand-text hover:underline"
              onClick={() => set({ reminders: [...form.reminders, REMINDER_CHOICES.find(([v]) => !form.reminders.includes(v))?.[0] ?? 30] })}
            >
              Add a reminder
            </button>
          )}
        </section>

        <section className="grid gap-2" aria-labelledby="ev-guests">
          <h3 id="ev-guests" className="flex items-center gap-2 text-sm font-semibold">
            <Users className="size-4 text-muted" aria-hidden /> Guests
          </h3>
          {organizer && !isOrganizer && (
            <p className="text-sm">
              Organiser: <span className="font-semibold">{organizer.name || organizer.email}</span>
              {organizer.name && <span className="text-muted"> ({organizer.email})</span>}
            </p>
          )}
          {form.attendees.length > 0 && (
            <ul className="grid gap-1">
              {form.attendees.map((a) => (
                <li key={a.email} className="flex items-center gap-2 rounded-xl border border-line px-3 py-1.5 text-sm">
                  <span className="min-w-0 flex-1 truncate">
                    {a.name ? `${a.name} ` : ""}
                    <span className="text-muted">{a.name ? `(${a.email})` : a.email}</span>
                  </span>
                  <span className={cx("shrink-0 rounded-full px-2 py-0.5 text-xs", a.partstat === "ACCEPTED" ? "bg-mint-tint text-pass" : a.partstat === "DECLINED" ? "bg-pink-tint" : "bg-blush text-muted")}>
                    {ANSWERS[a.partstat]}
                  </span>
                  {isOrganizer && (
                    <IconButton label={`Remove ${a.email}`} className="!size-8" onClick={() => set({ attendees: form.attendees.filter((x) => x.email !== a.email) })}>
                      <X className="size-4" aria-hidden />
                    </IconButton>
                  )}
                </li>
              ))}
            </ul>
          )}
          {isOrganizer && (
            <>
              <div className="flex gap-2">
                <input
                  value={guestText}
                  onChange={(e) => setGuestText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addGuests();
                    }
                  }}
                  aria-label="Add guests by email address"
                  placeholder="Email addresses, separated by commas"
                  className={inputClass}
                  autoComplete="off"
                />
                <Button onClick={() => addGuests()} disabled={!guestText.trim()}>
                  Add
                </Button>
              </div>
              <InlineError>{guestError || fields.attendees}</InlineError>
              {hasGuests && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={form.notify} onChange={(e) => set({ notify: e.target.checked })} />
                  {editing ? "Email the guests about this change" : "Email the guests an invitation"}
                </label>
              )}
            </>
          )}
        </section>

        <Field label="Notes">
          {(p) => <textarea {...p} value={form.description} rows={3} maxLength={20_000} onChange={(e) => set({ description: e.target.value })} className={cx(inputClass, "h-auto resize-y py-2 leading-relaxed")} />}
        </Field>

        {error && <InlineError>{error.message}</InlineError>}
      </form>
    </Modal>
  );
}

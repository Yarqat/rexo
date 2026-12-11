"use client";

import { CalendarCheck, CalendarDays, CalendarX, Check, HelpCircle, MapPin, Repeat, Users, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf } from "@/lib/client/api";
import { fmt, formatDay, localTimeZone } from "@/lib/client/dates";
import type { InvitationResponse, InvitationView, PartStat } from "@/lib/shared/workspace";
import { describeRecurrence } from "@/lib/shared/workspace";
import { Button, cx, useToast } from "../ui";

const SAID: Record<PartStat, string> = {
  ACCEPTED: "You are going.",
  TENTATIVE: "You said maybe.",
  DECLINED: "You declined.",
  "NEEDS-ACTION": "",
  DELEGATED: "You passed this on.",
};

function when(inv: InvitationView): string {
  if (inv.allDay) {
    return inv.start === inv.end ? `${formatDay(inv.start)}, all day` : `${formatDay(inv.start, { day: "numeric", month: "long" })} to ${formatDay(inv.end)}, all day`;
  }
  const s = new Date(inv.start);
  const e = new Date(inv.end);
  const day = fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const time = fmt({ hour: "numeric", minute: "2-digit" });
  return day.format(s) === day.format(e) ? `${day.format(s)}, ${time.format(s)} to ${time.format(e)}` : `${day.format(s)}, ${time.format(s)} to ${day.format(e)}, ${time.format(e)}`;
}

/** Shown in the reader for a message that carries a calendar invitation, answer or cancellation. */
export function InvitationCard({ folder, uid, part }: { folder: string; uid: number; part: string }) {
  const toast = useToast();
  const zone = useMemo(() => localTimeZone(), []);
  const query = `folder=${encodeURIComponent(folder)}&uid=${uid}&part=${encodeURIComponent(part)}`;
  const { data, error, mutate } = useSWR<InvitationView, ApiError>(`/mailapi/workspace/invitation?${query}&tz=${encodeURIComponent(zone)}`, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [busy, setBusy] = useState<string | null>(null);

  async function act(action: InvitationResponse | "remove" | "record", done: string) {
    setBusy(action);
    try {
      const view = await api<InvitationView>(`/mailapi/workspace/invitation?tz=${encodeURIComponent(zone)}`, { method: "POST", body: { folder, uid, part, action } });
      await mutate(view, { revalidate: false });
      toast(done);
    } catch (err) {
      toast(messageOf(err), "error");
    } finally {
      setBusy(null);
    }
  }

  if (error) {
    // An unreadable attachment is still listed below as a file to download.
    if (error.code === "unreadable_invitation" || error.code === "not_an_invitation") return null;
    return <p className="mb-3 rounded-xl border border-line bg-blush/60 px-3 py-2 text-sm text-muted">The invitation in this message could not be checked against your calendar: {error.message}</p>;
  }
  if (!data) {
    return (
      <div className="mb-3 grid gap-2 rounded-2xl border border-line p-4" aria-busy="true">
        <div className="skeleton h-5 w-1/2" />
        <div className="skeleton h-4 w-2/3" />
        <span className="sr-only">Loading invitation</span>
      </div>
    );
  }

  const inv = data;
  const cancelled = inv.method === "CANCEL";
  const reply = inv.method === "REPLY";
  const canAnswer = inv.method === "REQUEST" && !inv.fromMe && !inv.outdated;
  const Icon = cancelled ? CalendarX : reply ? CalendarCheck : CalendarDays;
  const answer = (r: InvitationResponse, label: string, done: string, IconEl: typeof Check) => (
    <Button
      variant={inv.myResponse === r ? "primary" : "outline"}
      busy={busy === r}
      disabled={busy !== null}
      aria-pressed={inv.myResponse === r}
      onClick={() => void act(r, done)}
      className="!h-9"
    >
      <IconEl className="size-4" aria-hidden /> {label}
    </Button>
  );
  const going = inv.attendees.filter((a) => a.partstat === "ACCEPTED").length;

  return (
    <section aria-label="Invitation" className={cx("mb-4 rounded-2xl border p-4", cancelled ? "border-line bg-blush/60" : "border-brand/30 bg-brand-tint/40")}>
      <div className="flex items-start gap-3">
        <span className={cx("grid size-10 shrink-0 place-items-center rounded-xl", cancelled ? "bg-pink-tint text-pink" : "bg-brand-tint text-brand-text")}>
          <Icon className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="label text-[0.65rem] text-muted">{cancelled ? "Cancelled event" : reply ? "Answer to your invitation" : inv.method === "REQUEST" ? "Invitation" : "Event"}</p>
          <h3 className={cx("heading text-base", cancelled && "line-through")}>{inv.summary || "(no title)"}</h3>
          <p className="mt-0.5 text-sm">{when(inv)}</p>
          {inv.recurrence && (
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
              <Repeat className="size-3.5" aria-hidden /> {describeRecurrence(inv.recurrence, (d) => formatDay(d, { day: "numeric", month: "long", year: "numeric" }))}
            </p>
          )}
          {inv.location && (
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
              <MapPin className="size-3.5 shrink-0" aria-hidden /> <span className="truncate">{inv.location}</span>
            </p>
          )}
          {inv.organizer && !reply && (
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
              <Users className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">
                {inv.fromMe ? "You organised this" : `From ${inv.organizer.name || inv.organizer.email}`}
                {inv.attendees.length > 0 ? ` · ${inv.attendees.length} ${inv.attendees.length === 1 ? "guest" : "guests"}${going ? `, ${going} going` : ""}` : ""}
              </span>
            </p>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {canAnswer && (
          <>
            {answer("ACCEPTED", "Accept", "You accepted. The organiser has been told and the event is in your calendar.", Check)}
            {answer("TENTATIVE", "Maybe", "You said maybe. The organiser has been told and the event is in your calendar.", HelpCircle)}
            {answer("DECLINED", "Decline", "You declined. The organiser has been told.", X)}
            {inv.myResponse && <span className="text-sm text-muted">{SAID[inv.myResponse]}</span>}
          </>
        )}
        {inv.method === "REQUEST" && inv.outdated && <p className="text-sm text-muted">Your calendar already has a newer version of this event.</p>}
        {inv.method === "REQUEST" && inv.fromMe && <p className="text-sm text-muted">This is an invitation you sent.</p>}
        {cancelled &&
          (inv.inCalendar ? (
            <Button busy={busy === "remove"} disabled={busy !== null} onClick={() => void act("remove", "The event was removed from your calendar.")} className="!h-9">
              <CalendarX className="size-4" aria-hidden /> Remove from my calendar
            </Button>
          ) : (
            <p className="text-sm text-muted">The organiser cancelled this event. It is not in your calendar.</p>
          ))}
        {reply && inv.replyFrom && (
          <>
            <p className="text-sm">
              <span className="font-semibold">{inv.replyFrom.name || inv.replyFrom.email}</span>{" "}
              {inv.replyFrom.partstat === "ACCEPTED" ? "is going." : inv.replyFrom.partstat === "TENTATIVE" ? "might go." : inv.replyFrom.partstat === "DECLINED" ? "is not going." : "answered."}
            </p>
            {inv.inCalendar && (
              <Button busy={busy === "record"} disabled={busy !== null} onClick={() => void act("record", "Their answer is now in your calendar.")} className="!h-9">
                Update my calendar
              </Button>
            )}
          </>
        )}
        {inv.inCalendar && !cancelled && (
          <Link href="/calendar" className="ml-auto text-sm font-semibold text-brand-text hover:underline">
            Open calendar
          </Link>
        )}
      </div>
    </section>
  );
}

/** The part number of a message's calendar invitation, if it has one. */
export function calendarPart(attachments: Array<{ part: string; contentType: string }>): string | null {
  return attachments.find((a) => ["text/calendar", "application/ics", "text/x-vcalendar"].includes(a.contentType.toLowerCase()))?.part ?? null;
}

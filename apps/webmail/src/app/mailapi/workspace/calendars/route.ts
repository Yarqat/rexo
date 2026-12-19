import { DEFAULT_CALENDAR_COLORS } from "@/lib/shared/workspace";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { checkName, createCalendar, DEFAULT_CALENDAR, deleteCollection, listCalendars, updateCalendar } from "@/lib/server/workspace/dav";
import { workspace } from "@/lib/server/workspace/route-helpers";

function cleanCalendar(body: Record<string, unknown>): { name: string; color: string } {
  const name = typeof body.name === "string" ? body.name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
  const color = typeof body.color === "string" ? body.color.toLowerCase() : "";
  const fields: Record<string, string> = {};
  if (!name || name.length > 100) fields.name = "Give the calendar a name of up to 100 characters.";
  if (!/^#[0-9a-f]{6}$/.test(color)) fields.color = "Choose a colour.";
  if (Object.keys(fields).length > 0) throw new HttpError(400, "invalid_calendar", "Check the marked fields.", fields);
  return { name, color };
}

export const GET = authed(async (ctx) => json({ items: await listCalendars(workspace(ctx).dav) }));

export const POST = authed(async (ctx) => {
  const body = await readJson<Record<string, unknown>>(ctx.request, 10_000);
  const { name, color } = cleanCalendar({ color: DEFAULT_CALENDAR_COLORS[1], ...body });
  const dav = workspace(ctx).dav;
  const existing = await listCalendars(dav);
  if (existing.length >= 50) throw new HttpError(400, "too_many_calendars", "You can have at most 50 calendars.");
  return json(await createCalendar(dav, name, color), 201);
});

export const PATCH = authed(async (ctx) => {
  const body = await readJson<Record<string, unknown>>(ctx.request, 10_000);
  const id = checkName(body.id, "calendar");
  const { name, color } = cleanCalendar(body);
  await updateCalendar(workspace(ctx).dav, id, name, color);
  return json({ id, name, color });
});

export const DELETE = authed(async (ctx) => {
  const id = checkName(ctx.url.searchParams.get("id"), "calendar");
  const dav = workspace(ctx).dav;
  const calendars = await listCalendars(dav);
  if (!calendars.some((c) => c.id === id)) throw new HttpError(404, "calendar_not_found", "That calendar no longer exists.");
  if (calendars.length <= 1 || id === DEFAULT_CALENDAR) {
    throw new HttpError(400, "calendar_required", "This calendar is your main one and cannot be deleted. Delete its events instead.");
  }
  await deleteCollection(dav, id);
  return json({ ok: true });
});

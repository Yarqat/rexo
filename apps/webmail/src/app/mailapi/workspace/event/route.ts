import { authed, json, readJson } from "@/lib/server/http";
import { loadEvent, removeEvent, saveEvent } from "@/lib/server/workspace/calendar";
import { checkName } from "@/lib/server/workspace/dav";
import { validateEventInput } from "@/lib/server/workspace/ical";
import { workspace, zoneParam } from "@/lib/server/workspace/route-helpers";

/** One event, for the editor. */
export const GET = authed(async (ctx) => {
  const p = ctx.url.searchParams;
  const calendarId = checkName(p.get("calendar"), "calendar");
  const name = checkName(p.get("name"), "event");
  return json(await loadEvent(workspace(ctx).dav, calendarId, name, zoneParam(ctx.url)));
});

export const POST = authed(async (ctx) => {
  const input = validateEventInput(await readJson<unknown>(ctx.request, 100_000));
  return json(await saveEvent(workspace(ctx), input, undefined, zoneParam(ctx.url)), 201);
});

/** Changes an event. The body also names it: `target: { calendarId, name, etag }`. */
export const PUT = authed(async (ctx) => {
  const body = await readJson<Record<string, unknown>>(ctx.request, 100_000);
  const t = (typeof body.target === "object" && body.target !== null ? body.target : {}) as Record<string, unknown>;
  const target = { calendarId: checkName(t.calendarId, "calendar"), name: checkName(t.name, "event"), etag: typeof t.etag === "string" ? t.etag : "" };
  const input = validateEventInput(body);
  return json(await saveEvent(workspace(ctx), input, target, zoneParam(ctx.url)));
});

export const DELETE = authed(async (ctx) => {
  const p = ctx.url.searchParams;
  const calendarId = checkName(p.get("calendar"), "calendar");
  const name = checkName(p.get("name"), "event");
  return json(await removeEvent(workspace(ctx), calendarId, name, p.get("etag") ?? "", p.get("notify") !== "0"));
});

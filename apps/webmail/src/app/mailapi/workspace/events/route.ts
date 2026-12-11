import { authed, json } from "@/lib/server/http";
import { occurrences } from "@/lib/server/workspace/calendar";
import { dateParam, workspace, zoneParam } from "@/lib/server/workspace/route-helpers";

/** Every event between `from` and `to` (ISO instants), with repeats expanded. */
export const GET = authed(async (ctx) => {
  const from = dateParam(ctx.url, "from");
  const to = dateParam(ctx.url, "to");
  return json({ items: await occurrences(workspace(ctx).dav, from, to, zoneParam(ctx.url)) });
});

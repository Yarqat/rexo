import { HttpError } from "@/lib/server/errors";
import { authed, json } from "@/lib/server/http";
import { isEntryId, removeMute } from "@/lib/server/mute-block";
import { segmentAfter } from "@/lib/server/sharing-routes";

export const DELETE = authed(async ({ url, session }) => {
  const id = segmentAfter(url, "mute");
  if (!isEntryId(id) || !(await removeMute(session, id))) throw new HttpError(404, "not_found", "That conversation is not muted.");
  return json({ ok: true });
});

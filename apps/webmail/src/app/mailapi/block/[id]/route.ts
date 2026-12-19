import { HttpError } from "@/lib/server/errors";
import { authed, json } from "@/lib/server/http";
import { isEntryId, removeBlock } from "@/lib/server/mute-block";
import { segmentAfter } from "@/lib/server/sharing-routes";

export const DELETE = authed(async ({ url, session }) => {
  const id = segmentAfter(url, "block");
  if (!isEntryId(id) || !(await removeBlock(session, id))) throw new HttpError(404, "not_found", "That sender is not blocked.");
  return json({ ok: true });
});

import { HttpError } from "@/lib/server/errors";
import { deleteFollowUp, isFollowUpId } from "@/lib/server/followups";
import { authed, json } from "@/lib/server/http";
import { segmentAfter } from "@/lib/server/sharing-routes";

export const DELETE = authed(async ({ url, session }) => {
  const id = segmentAfter(url, "followups");
  if (!isFollowUpId(id) || !(await deleteFollowUp(session.address, id))) throw new HttpError(404, "not_found", "That reminder no longer exists.");
  return json({ ok: true });
});

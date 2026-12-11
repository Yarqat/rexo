import { HttpError } from "@/lib/server/errors";
import { authed, json } from "@/lib/server/http";
import { cancelHeld } from "@/lib/server/outbox/restore";
import { isOutboxId } from "@/lib/server/outbox/store";
import { segmentAfter } from "@/lib/server/sharing-routes";

/**
 * Cancels a message waiting to be sent (later, or during undo send) and
 * returns what it contained, so the compose window can reopen it; with
 * `?keep=draft` it is put in Drafts instead.
 */
export const DELETE = authed(async ({ url, session, imap }) => {
  const id = segmentAfter(url, "outbox");
  if (!isOutboxId(id)) throw new HttpError(404, "not_found", "That message is no longer waiting to be sent.");
  return json(await cancelHeld(imap, session.address, id, url.searchParams.get("keep") === "draft" ? "draft" : null));
});

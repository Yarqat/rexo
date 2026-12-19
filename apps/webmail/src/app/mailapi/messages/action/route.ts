import type { ActionResult } from "@/lib/shared/types";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson, requireFolder, requireUids } from "@/lib/server/http";
import { performAction, type ServerAction } from "@/lib/server/imap";
import { getLabel, isLabelId } from "@/lib/server/labels";
import { assertCanChange } from "@/lib/server/rights";
import { saveUndo } from "@/lib/server/undo/store";

const ACTIONS: ServerAction[] = ["read", "unread", "flag", "unflag", "archive", "delete", "junk", "notjunk", "move", "copy", "label", "unlabel", "pin", "unpin"];

export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ folder?: unknown; uids?: unknown; action?: unknown; target?: unknown; labelId?: unknown }>(request);
  const folder = requireFolder(body.folder);
  const action = body.action as ServerAction;
  if (!ACTIONS.includes(action)) throw new HttpError(400, "invalid_request", "That action is not known.");
  const uids = requireUids(body.uids);
  const target = body.target === undefined || body.target === null ? undefined : requireFolder(body.target);
  let labelId: string | undefined;
  if (action === "label" || action === "unlabel") {
    if (!isLabelId(body.labelId)) throw new HttpError(400, "invalid_label", "Choose a label.");
    if (!(await getLabel(session.address, body.labelId))) throw new HttpError(404, "label_not_found", "That label no longer exists.");
    labelId = body.labelId;
  }
  const { undo, ...result } = await imap(async (client) => {
    // Labels and pins are keywords, which Dovecot quietly ignores without the right; ask first in another mailbox.
    if (labelId || action === "pin" || action === "unpin") await assertCanChange(session.address, client, folder);
    return performAction(client, { folder, uids, action, target, labelId });
  });
  const response: ActionResult = undo ? { ...result, undoId: await saveUndo(session.address, undo) } : result;
  return json(response);
});

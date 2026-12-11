import type { ActionResult, MessageAction } from "@/lib/shared/types";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson, requireFolder, requireUid } from "@/lib/server/http";
import { performAction } from "@/lib/server/imap";
import { saveUndo } from "@/lib/server/undo/store";

const ACTIONS: MessageAction[] = ["read", "unread", "flag", "unflag", "archive", "delete", "junk", "notjunk", "move", "copy"];

export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ folder?: unknown; uids?: unknown; action?: unknown; target?: unknown }>(request);
  const folder = requireFolder(body.folder);
  if (!ACTIONS.includes(body.action as MessageAction)) throw new HttpError(400, "invalid_request", "That action is not known.");
  if (!Array.isArray(body.uids) || body.uids.length === 0 || body.uids.length > 1000) {
    throw new HttpError(400, "invalid_request", "Select between 1 and 1,000 messages.");
  }
  const uids = [...new Set(body.uids.map(requireUid))];
  const target = body.target === undefined || body.target === null ? undefined : requireFolder(body.target);
  const { undo, ...result } = await imap((client) => performAction(client, { folder, uids, action: body.action as MessageAction, target }));
  const response: ActionResult = undo ? { ...result, undoId: await saveUndo(session.address, undo) } : result;
  return json(response);
});

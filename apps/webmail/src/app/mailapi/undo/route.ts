import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { applyUndo } from "@/lib/server/imap";
import { takeSnoozed } from "@/lib/server/snooze/store";
import { takeUndo } from "@/lib/server/undo/store";

/** Reverses one action (or one action done in several folders at once) from the undo ids it returned. */
export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ ids?: unknown }>(request);
  const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string").slice(0, 50) : [];
  if (ids.length === 0) throw new HttpError(400, "invalid_request", "There is nothing to undo.");

  const plans = (await Promise.all(ids.map((id) => takeUndo(session.address, id)))).filter((p) => p !== null);
  if (plans.length === 0) throw new HttpError(410, "undo_expired", "It is too late to undo that.");

  let restored = 0;
  for (const plan of plans) {
    // A snooze is forgotten first, so the worker cannot bring the messages back while they are being moved.
    if (plan.kind === "unsnooze") await takeSnoozed(session.address, plan.uids);
    restored += await imap((client) => applyUndo(client, plan));
  }
  if (restored === 0) throw new HttpError(409, "undo_nothing", "There was nothing left to undo: those messages were moved or deleted since.");
  return json({ ok: true, restored });
});

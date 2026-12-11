import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { deleteLabel, isLabelId, removeLabelKeyword, updateLabel } from "@/lib/server/labels";
import { segmentAfter } from "@/lib/server/sharing-routes";

function labelId(url: URL): string {
  const id = segmentAfter(url, "labels");
  if (!isLabelId(id)) throw new HttpError(404, "label_not_found", "That label no longer exists.");
  return id;
}

export const PATCH = authed(async ({ request, url, session }) => {
  const id = labelId(url);
  const body = await readJson<{ name?: unknown; color?: unknown }>(request, 10_000);
  return json(await updateLabel(session.address, id, body));
});

/** Deletes the label, then takes its keyword off messages in the person's own folders. */
export const DELETE = authed(async ({ url, session, imap }) => {
  const id = labelId(url);
  if (!(await deleteLabel(session.address, id))) throw new HttpError(404, "label_not_found", "That label no longer exists.");
  // Lists only show labels that exist, so a keyword left behind (the time ran out, or a shared folder) is harmless.
  const cleared = await imap((client) => removeLabelKeyword(client, id)).catch(() => 0);
  return json({ ok: true, cleared });
});

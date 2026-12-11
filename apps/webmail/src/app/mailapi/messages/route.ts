import type { SearchQuery } from "@/lib/shared/types";
import { refreshCredential } from "@/lib/server/background-credential";
import { HttpError } from "@/lib/server/errors";
import { authed, json, requireFolder } from "@/lib/server/http";
import { listMessages, parseFilter } from "@/lib/server/imap";
import { knownLabels, labelIds } from "@/lib/server/labels";
import { SNOOZED_FOLDER } from "@/lib/server/snooze/mail";
import { listSnoozed } from "@/lib/server/snooze/store";

export const GET = authed(async ({ url, session, imap }) => {
  const p = url.searchParams;
  const folder = requireFolder(p.get("folder"));
  const page = Number(p.get("page") ?? "1");
  const pageSize = Number(p.get("pageSize") ?? "50");
  if (!Number.isInteger(page) || page < 1 || page > 100_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpError(400, "invalid_request", "That page does not exist.");
  }
  const filter = parseFilter(p.get("filter"));
  const text = (name: string) => p.get(name)?.slice(0, 200) || undefined;
  const query: SearchQuery = {
    text: text("q"),
    from: text("from"),
    to: text("to"),
    subject: text("subject"),
    body: text("body"),
    since: text("since"),
    before: text("before"),
    unread: p.get("unread") === "1",
    flagged: p.get("flagged") === "1",
  };
  const [list, known] = await Promise.all([imap((client) => listMessages(client, folder, page, pageSize, query, filter)), labelIds(session.address)]);
  for (const item of list.items) item.labels = knownLabels(item.labels, known);
  if (folder === SNOOZED_FOLDER) {
    const until = new Map((await listSnoozed(session.address)).map((r) => [r.uid, new Date(r.until).toISOString()]));
    for (const item of list.items) {
      const at = until.get(item.uid);
      if (at) item.snoozedUntil = at;
    }
  }
  // Snoozed mail and messages sent later need the mailbox's current password when they are due.
  await refreshCredential(session).catch(() => {});
  return json(list);
});

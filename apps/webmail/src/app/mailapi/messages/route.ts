import type { SearchQuery } from "@/lib/shared/types";
import { refreshCredential } from "@/lib/server/background-credential";
import { HttpError } from "@/lib/server/errors";
import { listFollowUps } from "@/lib/server/followups";
import { authed, json, requireFolder } from "@/lib/server/http";
import { listMessages, parseFilter } from "@/lib/server/imap";
import { knownLabels, labelSearchContext } from "@/lib/server/labels";
import { notesPresent } from "@/lib/server/notes";
import { SNOOZED_FOLDER } from "@/lib/server/snooze/mail";
import { listSnoozed } from "@/lib/server/snooze/store";
import { trackedLookup } from "@/lib/server/tracked-lookup";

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
    // The search box's text may use the search syntax (from:, is:unread, "phrase", -word, ...).
    text: p.get("q")?.slice(0, 1000) || undefined,
    from: text("from"),
    to: text("to"),
    subject: text("subject"),
    body: text("body"),
    since: text("since"),
    before: text("before"),
    unread: p.get("unread") === "1",
    flagged: p.get("flagged") === "1",
  };
  const labels = await labelSearchContext(session.address);
  const waitingIds = filter?.kind === "waiting" ? (await listFollowUps(session.address)).filter((f) => f.status !== "replied").map((f) => f.messageId) : undefined;
  // "tracked": sent messages carrying the opt-in "opened" signal (meant for the Sent folder).
  const trackedIds = filter?.kind === "tracked" ? await trackedLookup()(session) : undefined;
  const list = await imap((client) =>
    listMessages(client, folder, page, pageSize, query, filter, { search: labels.context, filter: { self: session.address, waitingIds, trackedIds } }),
  );
  // One Redis call for the whole page.
  const withNotes = await notesPresent(
    session.address,
    list.items.map((i) => i.messageId),
  );
  for (const item of list.items) {
    item.labels = knownLabels(item.labels, labels.ids);
    if (item.messageId && withNotes.has(item.messageId)) item.hasNote = true;
  }
  if (folder === SNOOZED_FOLDER) {
    const until = new Map((await listSnoozed(session.address)).map((r) => [r.uid, new Date(r.until).toISOString()]));
    for (const item of list.items) {
      const at = until.get(item.uid);
      if (at) item.snoozedUntil = at;
    }
  }
  // Snoozed mail, reminders and messages sent later need the mailbox's current password when they are due.
  await refreshCredential(session).catch(() => {});
  return json(list);
});

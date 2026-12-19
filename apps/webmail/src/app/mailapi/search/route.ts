import type { SearchQuery } from "@/lib/shared/types";
import { HttpError } from "@/lib/server/errors";
import { authed, json } from "@/lib/server/http";
import { hasSearch } from "@/lib/server/imap";
import { labelSearchContext } from "@/lib/server/labels";
import { searchAllMail } from "@/lib/server/search/all-mail";

/** Search across all folders. Takes the same search fields as `/mailapi/messages`. */
export const GET = authed(async ({ url, session, imap }) => {
  const p = url.searchParams;
  const page = Number(p.get("page") ?? "1");
  const pageSize = Number(p.get("pageSize") ?? "50");
  if (!Number.isInteger(page) || page < 1 || page > 1000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpError(400, "invalid_request", "That page does not exist.");
  }
  const text = (name: string) => p.get(name)?.slice(0, 200) || undefined;
  const query: SearchQuery = {
    // The search syntax (from:, is:unread, "phrase", -word, ...) applies here too.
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
  // Listing every message in every folder is not a search; that is what opening a folder is for.
  if (!hasSearch(query)) throw new HttpError(400, "empty_search", "Type something to search for.");
  const labels = await labelSearchContext(session.address);
  return json(await searchAllMail(imap, query, page, pageSize, { includeTrashAndJunk: p.get("trash") === "1", search: labels.context }));
});

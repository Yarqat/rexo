import type { SearchQuery } from "@/lib/shared/types";
import { HttpError } from "@/lib/server/errors";
import { authed, json, requireFolder } from "@/lib/server/http";
import { listMessages } from "@/lib/server/imap";

export const GET = authed(async ({ url, imap }) => {
  const p = url.searchParams;
  const folder = requireFolder(p.get("folder"));
  const page = Number(p.get("page") ?? "1");
  const pageSize = Number(p.get("pageSize") ?? "50");
  if (!Number.isInteger(page) || page < 1 || page > 100_000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpError(400, "invalid_request", "That page does not exist.");
  }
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
  return json(await imap((client) => listMessages(client, folder, page, pageSize, query)));
});

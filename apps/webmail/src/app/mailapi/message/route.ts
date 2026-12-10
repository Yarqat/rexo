import { authed, json, requireFolder, requireUid } from "@/lib/server/http";
import { getMessage } from "@/lib/server/imap";
import { toDetail, type ViewMode } from "@/lib/server/message-view";

export const GET = authed(async ({ url, session, imap }) => {
  const folder = requireFolder(url.searchParams.get("folder"));
  const uid = requireUid(url.searchParams.get("uid"));
  // "compose" returns formatting-only HTML that is safe to place in the editor for a reply.
  const mode: ViewMode = url.searchParams.get("mode") === "compose" ? "compose" : url.searchParams.get("images") === "1" ? "proxy" : "block";
  const raw = await imap((client) => getMessage(client, folder, uid));
  return json(toDetail(session.address, raw, mode));
});

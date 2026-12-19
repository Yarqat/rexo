import { authed, json, requireFolder, requireUid } from "@/lib/server/http";
import { getThread } from "@/lib/server/imap";

export const GET = authed(async ({ url, imap }) => {
  const folder = requireFolder(url.searchParams.get("folder"));
  const uid = requireUid(url.searchParams.get("uid"));
  return json({ items: await imap((client) => getThread(client, folder, uid)) });
});

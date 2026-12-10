import { authed, json, readJson, requireFolder } from "@/lib/server/http";
import { emptyFolder } from "@/lib/server/imap";

export const POST = authed(async ({ request, imap }) => {
  const body = await readJson<{ path?: unknown }>(request);
  const path = requireFolder(body.path);
  return json({ removed: await imap((client) => emptyFolder(client, path)) });
});

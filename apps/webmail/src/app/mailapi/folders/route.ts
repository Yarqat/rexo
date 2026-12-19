import { authed, json, readJson, requireFolder, requireString, setSessionCookie } from "@/lib/server/http";
import { createFolder, deleteFolder, listFolders, renameFolder } from "@/lib/server/imap";

export const GET = authed(async ({ imap, session }) => {
  const items = await imap(listFolders);
  // The app asks for folders about once a minute, which makes this the natural
  // place to keep the cookie's lifetime sliding along with the session in Redis.
  await setSessionCookie(session.id);
  return json({ items });
});

export const POST = authed(async ({ request, imap }) => {
  const body = await readJson<{ name?: unknown; parent?: unknown }>(request);
  const name = requireString(body.name, "name", 200);
  const parent = body.parent ? requireFolder(body.parent) : "";
  const path = await imap((client) => createFolder(client, name, parent));
  return json({ path }, 201);
});

export const PATCH = authed(async ({ request, imap }) => {
  const body = await readJson<{ path?: unknown; name?: unknown }>(request);
  const path = requireFolder(body.path);
  const name = requireString(body.name, "name", 200);
  return json({ path: await imap((client) => renameFolder(client, path, name)) });
});

export const DELETE = authed(async ({ request, imap }) => {
  const body = await readJson<{ path?: unknown }>(request);
  const path = requireFolder(body.path);
  await imap((client) => deleteFolder(client, path));
  return json({ ok: true });
});

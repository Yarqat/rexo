import { authed, json, readJson } from "@/lib/server/http";
import { loadSettings } from "@/lib/server/settings";
import { loadBook, saveBook } from "@/lib/server/signatures";

/** The mailbox's signatures and which one goes where. */
export const GET = authed(async ({ session }) => {
  const settings = await loadSettings(session.address);
  return json(await loadBook(session.address, settings.signature));
});

/** Replaces the whole list and the choices, as the signatures editor saves them. */
export const PUT = authed(async ({ request, session }) => {
  return json(await saveBook(session.address, await readJson<unknown>(request, 1024 * 1024)));
});

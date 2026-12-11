import { authed, json, readJson } from "@/lib/server/http";
import { sanitizeComposeHtml } from "@/lib/server/sanitize";
import { HttpError } from "@/lib/server/errors";

/**
 * Cleans HTML typed or pasted into the message's HTML view before the editor
 * shows it, with the same rules as sending: formatting, links and the
 * person's own uploaded pictures. Nothing in it can run in the webmail.
 */
export const POST = authed(async ({ request }) => {
  const { html } = await readJson<{ html?: unknown }>(request, 2 * 1024 * 1024);
  if (typeof html !== "string") throw new HttpError(400, "invalid_request", "The HTML could not be read.");
  return json({ html: sanitizeComposeHtml(html) });
});

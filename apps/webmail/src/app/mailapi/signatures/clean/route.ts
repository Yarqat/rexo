import { authed, json, readJson } from "@/lib/server/http";
import { cleanSignatureHtml, signatureImageIds } from "@/lib/server/signatures";

/**
 * Cleans HTML typed or pasted into the signature's source view before the
 * page shows it, so nothing in it ever runs in the webmail.
 */
export const POST = authed(async ({ request, session }) => {
  const { html } = await readJson<{ html?: unknown }>(request, 256 * 1024);
  return json({ html: cleanSignatureHtml(html, await signatureImageIds(session.address)) });
});

import { authed, json, readJson } from "@/lib/server/http";
import { loadMailRules, saveMailRules } from "@/lib/server/mail-rules/service";

/** Filters and the automatic reply of the signed-in mailbox, stored on the mail server over ManageSieve. */
export const GET = authed(async ({ session }) => json(await loadMailRules(session)));

/** Body: `{ rules?, vacation? }`; whatever is left out stays as it is. */
export const PUT = authed(async ({ request, session, imap }) => {
  const body = await readJson<unknown>(request, 300_000);
  return json(await saveMailRules(session, body, { imap }));
});

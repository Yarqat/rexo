import { buildMessage, sendMessage } from "@/lib/server/compose";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson, requireFolder, requireUid } from "@/lib/server/http";
import { locked } from "@/lib/server/imap";
import { readHeader } from "@/lib/server/mime";
import { takeToken } from "@/lib/server/rate-limit";
import { assertCanChange } from "@/lib/server/rights";
import { loadSettings } from "@/lib/server/settings";
import { postOneClick, UnsafeUrlError } from "@/lib/server/ssrf";
import { unsubscribePlan } from "@/lib/server/unsubscribe";

/** Unsubscribing makes the server contact somebody else, so it is limited per mailbox. */
export const UNSUBSCRIBES_PER_HOUR = 30;

/**
 * Unsubscribes from a mailing list, using only what the message's own
 * headers say (read again from the mail server; nothing from the browser).
 */
export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ folder?: unknown; uid?: unknown }>(request, 10_000);
  const folder = requireFolder(body.folder);
  const uid = requireUid(body.uid);

  const { plan, owner } = await imap(async (client) => {
    // In another mailbox this unsubscribes that mailbox: it needs the right to change it.
    const owner = await assertCanChange(session.address, client, folder);
    const headers = await locked(client, folder, async () => {
      const row = await client.fetchOne(String(uid), { uid: true, headers: ["list-unsubscribe", "list-unsubscribe-post"] }, { uid: true });
      if (!row) throw new HttpError(404, "message_not_found", "That message is no longer in this folder.");
      return row.headers;
    });
    return { plan: unsubscribePlan(readHeader(headers, "list-unsubscribe"), readHeader(headers, "list-unsubscribe-post")), owner };
  });
  if (!plan) throw new HttpError(400, "no_unsubscribe", "This message does not say how to unsubscribe.");
  if (plan.method === "link") return json({ result: "open", url: plan.url });

  await takeToken("unsubscribe", session.address, UNSUBSCRIBES_PER_HOUR, 60 * 60);
  if (plan.method === "one-click") {
    try {
      await postOneClick(plan.url);
    } catch (err) {
      const why = err instanceof UnsafeUrlError ? ` ${err.message}` : "";
      throw new HttpError(502, "unsubscribe_failed", `The sender's server did not confirm the unsubscribe.${why}`);
    }
    return json({ result: "done" });
  }

  // A mail would go out from the person's own address, not the other mailbox's.
  if (owner) throw new HttpError(400, "unsubscribe_own_mailbox", "Unsubscribing by email works for your own mailbox only.");
  const settings = await loadSettings(session.address);
  const built = await buildMessage(
    { address: session.address },
    settings,
    { to: plan.to, cc: "", bcc: "", subject: plan.subject, format: "text", html: "", text: plan.body, uploads: [] },
    { draft: false },
  );
  await sendMessage(session, built);
  return json({ result: "done" });
});

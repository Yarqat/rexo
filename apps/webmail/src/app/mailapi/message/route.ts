import { requestedAccount } from "@/lib/server/accounts";
import { isFirstTimeSender } from "@/lib/server/contacts/index";
import { serverHostname } from "@/lib/server/env";
import { authed, json, requireFolder, requireUid } from "@/lib/server/http";
import { getMessage } from "@/lib/server/imap";
import { keepKnownLabels, labelIds } from "@/lib/server/labels";
import { toDetail, type ViewMode } from "@/lib/server/message-view";
import { loadSettings } from "@/lib/server/settings";
import { isTrustedSender, readAuthResults, senderWarning } from "@/lib/server/trust";

export const GET = authed(async ({ request, url, session, imap }) => {
  const folder = requireFolder(url.searchParams.get("folder"));
  const uid = requireUid(url.searchParams.get("uid"));
  const [raw, settings, known] = await Promise.all([imap((client) => getMessage(client, folder, uid)), loadSettings(session.address), labelIds(session.address)]);
  const sender = raw.summary.from[0];
  // "compose" returns formatting-only HTML that is safe to place in the editor for a reply.
  // Pictures load (through the proxy) when asked, or always for a sender on the trusted list.
  const asked = url.searchParams.get("mode") === "compose" ? "compose" : url.searchParams.get("images") === "1" ? "proxy" : "block";
  const mode: ViewMode = asked === "block" && isTrustedSender(sender?.address, settings.trustedImageSenders) ? "proxy" : asked;

  // Only this server's own Authentication-Results count (REXO_HOSTNAME is its authserv-id).
  const auth = readAuthResults(raw.authResults ?? [], serverHostname());
  const own = session.address.slice(session.address.lastIndexOf("@") + 1).toLowerCase();
  const isSelf = sender?.address?.toLowerCase() === session.address.toLowerCase();
  const firstTime = sender?.address && !isSelf ? await isFirstTimeSender(session.address, sender.address).catch(() => null) : null;
  const warning = isSelf ? null : senderWarning(sender, { auth, knownDomains: [own], firstTime: firstTime === true });

  // A tab working on another signed-in mailbox names it. The picture and inline-part links in
  // the HTML must name it too, or the browser would load them as the cookie's active mailbox.
  const account = requestedAccount(request) ? session.address : undefined;
  const detail = toDetail(session.address, raw, mode, { ...(auth ? { auth } : {}), ...(warning ? { senderWarning: warning } : {}) }, { account });
  keepKnownLabels(detail, known);
  return json(detail);
});

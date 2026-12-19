import { sendMessage } from "@/lib/server/compose";
import { MDN_SENT_FLAG, prepareReceipt, receiptRequest } from "@/lib/server/delivery";
import { publicHostname } from "@/lib/server/env";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson, requireFolder, requireUid } from "@/lib/server/http";
import { addFlags } from "@/lib/server/imap";
import { loadSettings } from "@/lib/server/settings";

/** Did the sender of this message ask for a read receipt? `request` is null when not. */
export const GET = authed(async ({ url, session, imap }) => {
  const folder = requireFolder(url.searchParams.get("folder"));
  const uid = requireUid(url.searchParams.get("uid"));
  const request = await imap((client) => receiptRequest(client, folder, uid, session.address));
  return json({ request });
});

/**
 * Answers a request for a read receipt: "send" sends one, "decline" only
 * records that the person chose not to. Either way the message is marked
 * ($MDNSent) so neither webmail nor another mail app asks again. Never
 * done without the person pressing the button.
 */
export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ folder?: unknown; uid?: unknown; action?: unknown }>(request);
  const folder = requireFolder(body.folder);
  const uid = requireUid(body.uid);
  if (body.action !== "send" && body.action !== "decline") throw new HttpError(400, "invalid_request", "Choose to send the receipt or not.");

  if (body.action === "send") {
    const settings = await loadSettings(session.address);
    const host = publicHostname() || (request.headers.get("host") ?? "").split(":")[0] || "localhost";
    const receipt = await imap((client) => prepareReceipt(client, folder, uid, { address: session.address, name: settings.displayName }, host));
    await sendMessage(session, { stored: receipt.raw, wire: receipt.raw, from: session.address, recipients: [receipt.to], messageId: receipt.messageId, uploads: [] });
  }
  // The receipt is sent; failing to mark the message must not look like a failure to send.
  await imap((client) => addFlags(client, folder, [uid], [MDN_SENT_FLAG])).catch(() => {});
  return json({ ok: true });
});

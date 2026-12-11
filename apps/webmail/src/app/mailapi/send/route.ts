import type { ComposePayload } from "@/lib/shared/types";
import { rememberCredential } from "@/lib/server/background-credential";
import { sendMessage } from "@/lib/server/compose";
import { authed, json, readJson, requireFutureTime } from "@/lib/server/http";
import { deleteMessages } from "@/lib/server/imap";
import { referencedUploadIds } from "@/lib/server/inline-images";
import { buildOutgoing } from "@/lib/server/outgoing";
import { requireFollowUpDays, WATCH_AFTER_DUE_MS } from "@/lib/server/followups";
import { finishSent, startFollowUp } from "@/lib/server/outbox/deliver";
import { scheduleAt, SEND_LATER_MAX_MS, SEND_LATER_MIN_MS } from "@/lib/server/outbox/store";
import { loadSettings } from "@/lib/server/settings";
import { pinUpload } from "@/lib/server/uploads";

type SendBody = ComposePayload & { sendAt?: unknown; remindIfNoReplyDays?: unknown };

const DAY = 24 * 60 * 60 * 1000;

/**
 * Sends at once. With undo send switched on, the compose window uses
 * `/mailapi/outbox` instead. With `sendAt`, the message is held and sent by
 * the outbox worker at that time (send later).
 */
export const POST = authed(async ({ request, session, imap }) => {
  const { sendAt: rawSendAt, remindIfNoReplyDays, ...payload } = await readJson<SendBody>(request, 5 * 1024 * 1024);
  const settings = await loadSettings(session.address);
  const followUpDays = remindIfNoReplyDays === undefined || remindIfNoReplyDays === null ? undefined : requireFollowUpDays(remindIfNoReplyDays, "remindIfNoReplyDays");

  if (rawSendAt !== undefined && rawSendAt !== null) {
    const sendAt = requireFutureTime(rawSendAt, "sendAt", SEND_LATER_MIN_MS, SEND_LATER_MAX_MS);
    // Checked now, so a mistake is reported while the window is still open. The "opened" signal is registered when it goes out.
    await buildOutgoing(session.address, settings, payload, { register: false });
    // Attachments and pictures are normally removed after a day; these must wait for the message.
    const ids = [...(Array.isArray(payload.uploads) ? payload.uploads : []), ...(payload.format === "html" ? referencedUploadIds(String(payload.html ?? "")) : [])];
    await Promise.all(ids.filter((id): id is string => typeof id === "string").map((id) => pinUpload(session.address, id, sendAt + 24 * 60 * 60 * 1000)));
    const { draft, ...held } = payload;
    await rememberCredential(session, sendAt + (followUpDays ? followUpDays * DAY + WATCH_AFTER_DUE_MS : 0));
    const item = await scheduleAt(session, held, sendAt, Date.now(), { followUpDays });
    // The message now waits in the outbox; a copy in Drafts could be sent a second time by hand.
    if (draft && typeof draft.folder === "string" && Number.isInteger(draft.uid) && draft.uid > 0) {
      await imap((client) => deleteMessages(client, draft.folder, [draft.uid])).catch(() => {});
    }
    return json({ ok: true, scheduled: item }, 201);
  }

  // Checks the From address and registers the "opened" signal before anything is sent.
  const built = await buildOutgoing(session.address, settings, payload);

  await sendMessage(session, built);

  // The message is on its way. Nothing below may turn that into an error,
  // or the person would send it a second time.
  const savedToSent = await finishSent(imap, session.address, payload, built).catch(() => false);
  if (followUpDays) {
    await rememberCredential(session, Date.now() + followUpDays * DAY + WATCH_AFTER_DUE_MS).catch(() => {});
    await startFollowUp(session.address, built, String(payload.subject ?? ""), followUpDays).catch(() => {});
  }
  return json({ ok: true, savedToSent });
});

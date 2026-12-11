import { DEFAULT_UNDO_SEND_DELAY, type ComposePayload, type OutboxItem } from "@/lib/shared/types";
import { rememberCredential } from "@/lib/server/background-credential";
import { HttpError } from "@/lib/server/errors";
import { requireFollowUpDays, WATCH_AFTER_DUE_MS } from "@/lib/server/followups";
import { authed, json, readJson } from "@/lib/server/http";
import { buildOutgoing } from "@/lib/server/outgoing";
import { cancelHeld } from "@/lib/server/outbox/restore";
import { dismiss, isOutboxId, listOutbox, scheduleSend, sendNow } from "@/lib/server/outbox/store";
import { loadSettings } from "@/lib/server/settings";

/** Held, sending, failed and just-sent messages, so a reloaded page can show them again. */
export const GET = authed(async ({ session }) => {
  return json({ items: await listOutbox(session.address) });
});

/** Sends a message after the mailbox's undo-send delay. */
export const POST = authed(async ({ request, session }) => {
  const { remindIfNoReplyDays, ...payload } = await readJson<ComposePayload & { remindIfNoReplyDays?: unknown }>(request, 5 * 1024 * 1024);
  const followUpDays = remindIfNoReplyDays === undefined || remindIfNoReplyDays === null ? undefined : requireFollowUpDays(remindIfNoReplyDays, "remindIfNoReplyDays");
  const settings = await loadSettings(session.address);
  const delay = settings.undoSendSeconds ?? DEFAULT_UNDO_SEND_DELAY;
  if (delay === 0) throw new HttpError(409, "undo_send_off", "Undo send is switched off. Reload the page and send again.");
  // Checked now, so a mistyped address, a From address the mailbox may not use or a missing attachment
  // is reported while the window is still open. The "opened" signal is registered only when it goes out.
  await buildOutgoing(session.address, settings, payload, { register: false });
  if (followUpDays) await rememberCredential(session, Date.now() + delay * 1000 + followUpDays * 24 * 60 * 60 * 1000 + WATCH_AFTER_DUE_MS);
  const item: OutboxItem = await scheduleSend(session, payload, delay, Date.now(), { followUpDays });
  return json(item, 201);
});

function readId(value: unknown): string {
  if (!isOutboxId(value)) throw new HttpError(400, "invalid_request", "That message reference is not valid.");
  return value;
}

/**
 * Undo: stops a held message and hands it back for editing, or, with
 * `keep: "draft"`, puts it in Drafts. Also reopens a message that failed.
 */
export const DELETE = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ id?: unknown; keep?: unknown }>(request);
  const id = readId(body.id);
  return json(await cancelHeld(imap, session.address, id, body.keep === "draft" ? "draft" : null));
});

/** `send-now` skips the rest of the wait; `dismiss` forgets a finished message once its result was seen. */
export const PATCH = authed(async ({ request, session }) => {
  const body = await readJson<{ id?: unknown; action?: unknown }>(request);
  const id = readId(body.id);
  if (body.action === "send-now") {
    if (!(await sendNow(session.address, id))) throw new HttpError(409, "already_sent", "The message is already on its way.");
    return json({ ok: true });
  }
  if (body.action === "dismiss") {
    await dismiss(session.address, id);
    return json({ ok: true });
  }
  throw new HttpError(400, "invalid_request", "That action is not known.");
});

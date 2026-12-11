import { DEFAULT_UNDO_SEND_DELAY, type ComposePayload, type OutboxItem, type RestoredCompose } from "@/lib/shared/types";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson } from "@/lib/server/http";
import { buildOutgoing } from "@/lib/server/outgoing";
import { restoredCompose, saveHeldAsDraft } from "@/lib/server/outbox/restore";
import { cancelSend, dismiss, forgetJob, isOutboxId, keepAsFailed, listOutbox, reopenFailed, scheduleSend, sendNow } from "@/lib/server/outbox/store";
import { loadSettings } from "@/lib/server/settings";

/** Held, sending, failed and just-sent messages, so a reloaded page can show them again. */
export const GET = authed(async ({ session }) => {
  return json({ items: await listOutbox(session.address) });
});

/** Sends a message after the mailbox's undo-send delay. */
export const POST = authed(async ({ request, session }) => {
  const payload = await readJson<ComposePayload>(request, 5 * 1024 * 1024);
  const settings = await loadSettings(session.address);
  const delay = settings.undoSendSeconds ?? DEFAULT_UNDO_SEND_DELAY;
  if (delay === 0) throw new HttpError(409, "undo_send_off", "Undo send is switched off. Reload the page and send again.");
  // Checked now, so a mistyped address, a From address the mailbox may not use or a missing attachment
  // is reported while the window is still open. The "opened" signal is registered only when it goes out.
  await buildOutgoing(session.address, settings, payload, { register: false });
  const item: OutboxItem = await scheduleSend(session, payload, delay);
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
  const cancelled = await cancelSend(session.address, id);
  let job = cancelled.cancelled ? cancelled.job : null;
  if (!cancelled.cancelled) {
    if (cancelled.state === "failed") job = await reopenFailed(session.address, id);
    else if (cancelled.state === "sending" || cancelled.state === "sent") {
      throw new HttpError(409, "already_sent", "Too late: the message has already been sent.");
    }
  }
  if (!job) throw new HttpError(404, "not_found", "That message is no longer waiting to be sent.");

  if (body.keep === "draft") {
    try {
      await saveHeldAsDraft(imap, job);
    } catch {
      // It will not be sent, and must not be lost either: keep it in the list so it can be opened later.
      await keepAsFailed(session.address, id, "Sending was cancelled, but the message could not be saved to Drafts. Open it from here.");
      throw new HttpError(503, "draft_not_saved", "Sending was cancelled, but the message could not be saved to Drafts. It is kept in the list at the bottom of the screen; open it from there.");
    }
    await forgetJob(session.address, id);
    return json({ ok: true, savedToDrafts: true });
  }
  const restored: RestoredCompose = await restoredCompose(job);
  await forgetJob(session.address, id);
  return json({ ok: true, restored });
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

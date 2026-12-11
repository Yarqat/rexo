import type { ImapFlow } from "imapflow";
import type { RestoredCompose, UploadInfo } from "@/lib/shared/types";
import { buildMessage } from "../compose";
import { appendMessage, deleteMessages, folderForRole } from "../imap";
import { referencedUploadIds } from "../inline-images";
import { loadSettings } from "../settings";
import { getUpload } from "../uploads";
import { HttpError } from "../errors";
import { cancelSend, forgetJob, keepAsFailed, reopenFailed, type OutboxJob } from "./store";

type ImapRunner = <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;

async function infos(owner: string, ids: string[]): Promise<UploadInfo[]> {
  const found = await Promise.all(ids.map((id) => getUpload(owner, id)));
  return found.filter((u): u is UploadInfo => u !== null);
}

/** What the compose window needs to reopen a held message exactly as it was. */
export async function restoredCompose(job: OutboxJob): Promise<RestoredCompose> {
  const uploadIds = Array.isArray(job.payload.uploads) ? job.payload.uploads.filter((x): x is string => typeof x === "string") : [];
  const inlineIds = job.payload.format === "html" ? referencedUploadIds(String(job.payload.html ?? "")) : [];
  return { payload: job.payload, uploads: await infos(job.address, uploadIds), inlineImages: await infos(job.address, inlineIds) };
}

/**
 * Undo send, and cancelling a message scheduled for later: stops it and hands
 * it back for editing, or with `keep: "draft"` puts it in Drafts. Also
 * reopens a message that failed.
 */
export async function cancelHeld(
  imap: ImapRunner,
  address: string,
  id: string,
  keep: "draft" | null,
): Promise<{ ok: true; restored: RestoredCompose } | { ok: true; savedToDrafts: true }> {
  const cancelled = await cancelSend(address, id);
  let job = cancelled.cancelled ? cancelled.job : null;
  if (!cancelled.cancelled) {
    if (cancelled.state === "failed") job = await reopenFailed(address, id);
    else if (cancelled.state === "sending" || cancelled.state === "sent") {
      throw new HttpError(409, "already_sent", "Too late: the message has already been sent.");
    }
  }
  if (!job) throw new HttpError(404, "not_found", "That message is no longer waiting to be sent.");

  if (keep === "draft") {
    try {
      await saveHeldAsDraft(imap, job);
    } catch {
      // It will not be sent, and must not be lost either: keep it in the list so it can be opened later.
      await keepAsFailed(address, id, "Sending was cancelled, but the message could not be saved to Drafts. Open it from here.");
      throw new HttpError(503, "draft_not_saved", "Sending was cancelled, but the message could not be saved to Drafts. It is kept in the list at the bottom of the screen; open it from there.");
    }
    await forgetJob(address, id);
    return { ok: true, savedToDrafts: true };
  }
  const restored = await restoredCompose(job);
  await forgetJob(address, id);
  return { ok: true, restored };
}

/**
 * Puts a held message in Drafts instead of reopening it, for when another
 * message is already being written. Replaces the draft it was sent from.
 */
export async function saveHeldAsDraft(imap: ImapRunner, job: OutboxJob): Promise<void> {
  const settings = await loadSettings(job.address);
  const built = await buildMessage({ address: job.address }, settings, job.payload, { draft: true });
  await imap(async (client) => {
    const drafts = await folderForRole(client, "drafts");
    const uid = await appendMessage(client, drafts, built.stored, ["\\Draft", "\\Seen"], built.messageId);
    const old = job.payload.draft;
    if (uid !== null && old && typeof old.folder === "string" && Number.isInteger(old.uid) && old.uid > 0) {
      await deleteMessages(client, old.folder, [old.uid]).catch(() => {});
    }
  });
}

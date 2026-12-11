import type { ImapFlow } from "imapflow";
import type { RestoredCompose, UploadInfo } from "@/lib/shared/types";
import { buildMessage } from "../compose";
import { appendMessage, deleteMessages, folderForRole } from "../imap";
import { referencedUploadIds } from "../inline-images";
import { loadSettings } from "../settings";
import { getUpload } from "../uploads";
import type { OutboxJob } from "./store";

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

import type { ComposePayload, DraftState, UploadInfo } from "@/lib/shared/types";
import { formatAddressList } from "@/lib/shared/format";
import { buildMessage, DRAFT_HEADER, parseDraftHeader } from "@/lib/server/compose";
import { authed, json, readJson, requireFolder, requireUid } from "@/lib/server/http";
import { appendMessage, deleteMessages, folderForRole, getAttachment, getHeader, getMessage } from "@/lib/server/imap";
import { restoreInlineImages } from "@/lib/server/inline-images";
import { loadSettings } from "@/lib/server/settings";
import { saveUploadBuffer } from "@/lib/server/uploads";

/** Opens a saved draft for editing. Its attachments are copied back into the upload area. */
export const GET = authed(async ({ url, session, imap }) => {
  const folder = requireFolder(url.searchParams.get("folder"));
  const uid = requireUid(url.searchParams.get("uid"));

  const message = await imap((client) => getMessage(client, folder, uid));
  const saved = parseDraftHeader(await imap((client) => getHeader(client, folder, uid, DRAFT_HEADER)));
  // Pictures in the body go back into the editor; any the body does not show come back as attachments.
  const restored =
    message.rawHtml !== null
      ? await restoreInlineImages(session.address, message.rawHtml, message.structure.inline, async (part) => (await imap((client) => getAttachment(client, folder, uid, { part: part.part }))).body)
      : null;
  const uploads: UploadInfo[] = [];
  for (const part of [...message.structure.attachments, ...message.structure.inline.filter((p) => !restored?.used.has(p.part))]) {
    const { info, body } = await imap((client) => getAttachment(client, folder, uid, { part: part.part }));
    uploads.push(await saveUploadBuffer(session.address, info.filename, info.contentType, body));
  }

  const state: DraftState = {
    // A draft written in another mail app has no saved field text; fall back to its headers.
    to: saved?.to ?? formatAddressList(message.summary.to),
    cc: saved?.cc ?? formatAddressList(message.summary.cc),
    bcc: saved?.bcc ?? formatAddressList(message.bcc),
    subject: message.summary.subject,
    format: saved?.format ?? (message.rawHtml !== null ? "html" : "text"),
    html: restored?.html ?? "",
    text: message.text,
    uploads,
    inlineImages: restored?.images ?? [],
    inReplyTo: message.inReplyTo,
    references: message.references,
    from: saved?.from ?? "",
  };
  return json(state);
});

/** Saves the compose window as a draft, replacing the previous copy of the same draft. */
export const POST = authed(async ({ request, session, imap }) => {
  const payload = await readJson<ComposePayload>(request, 5 * 1024 * 1024);
  const settings = await loadSettings(session.address);
  const built = await buildMessage(session, settings, payload, { draft: true });

  const result = await imap(async (client) => {
    const drafts = await folderForRole(client, "drafts");
    const uid = await appendMessage(client, drafts, built.stored, ["\\Draft", "\\Seen"], built.messageId);
    // The new copy is stored before the old one is removed, so a failure never loses the draft.
    if (payload.draft && uid !== null) {
      const old = { folder: requireFolder(payload.draft.folder), uid: requireUid(payload.draft.uid) };
      await deleteMessages(client, old.folder, [old.uid]).catch(() => {});
    }
    return { folder: drafts, uid };
  });
  return json(result);
});

export const DELETE = authed(async ({ request, imap }) => {
  const body = await readJson<{ folder?: unknown; uid?: unknown }>(request);
  const folder = requireFolder(body.folder);
  const uid = requireUid(body.uid);
  await imap((client) => deleteMessages(client, folder, [uid]));
  return json({ ok: true });
});

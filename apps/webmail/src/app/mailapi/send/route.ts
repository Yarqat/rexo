import type { ComposePayload } from "@/lib/shared/types";
import { buildMessage, newMessageId, sendMessage } from "@/lib/server/compose";
import { createReadSignal } from "@/lib/server/delivery";
import { authed, json, readJson, requireFolder, requireUid } from "@/lib/server/http";
import { addFlags, appendMessage, deleteMessages, folderForRole } from "@/lib/server/imap";
import { loadSettings } from "@/lib/server/settings";
import { resolveIdentity } from "@/lib/server/sharing";
import { deleteUpload } from "@/lib/server/uploads";

export const POST = authed(async ({ request, session, imap }) => {
  const payload = await readJson<ComposePayload>(request, 5 * 1024 * 1024);
  const settings = await loadSettings(session.address);
  // Checked here, before anything is sent, against what the API allows this mailbox now.
  const identity = await resolveIdentity(session.address, payload.from);
  // delivery: the Message-ID is chosen first so the "opened" signal can be registered for it.
  const messageId = newMessageId(identity?.address ?? session.address);
  const readSignalUrl = payload.readSignal === true && payload.format === "html" ? await createReadSignal(session.address, messageId) : undefined;
  const built = await buildMessage(session, settings, payload, {
    draft: false,
    identity,
    messageId,
    readReceipt: payload.readReceipt === true,
    readSignalUrl,
  });

  await sendMessage(session, built);

  // The message is on its way. Nothing below may turn that into an error,
  // or the person would send it a second time.
  let savedToSent = true;
  try {
    await imap(async (client) => {
      const sent = await folderForRole(client, "sent");
      await appendMessage(client, sent, built.stored, ["\\Seen"], built.messageId);
    });
  } catch {
    savedToSent = false;
  }

  await imap(async (client) => {
    if (payload.source) {
      const flag = payload.source.kind === "forward" ? "$Forwarded" : "\\Answered";
      await addFlags(client, requireFolder(payload.source.folder), [requireUid(payload.source.uid)], [flag]);
    }
    if (payload.draft) {
      await deleteMessages(client, requireFolder(payload.draft.folder), [requireUid(payload.draft.uid)]);
    }
  }).catch(() => {});
  await Promise.all(built.uploads.map((u) => deleteUpload(session.address, u.id).catch(() => {})));

  return json({ ok: true, savedToSent });
});

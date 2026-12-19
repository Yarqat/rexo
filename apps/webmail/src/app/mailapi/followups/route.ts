import { rememberCredential } from "@/lib/server/background-credential";
import { HttpError } from "@/lib/server/errors";
import { createFollowUp, dueAfterDays, listFollowUps, requireFollowUpDays, WATCH_AFTER_DUE_MS, type FollowUp } from "@/lib/server/followups";
import { authed, json, readJson, requireFolder, requireUid } from "@/lib/server/http";
import { locked } from "@/lib/server/imap";
import { folderOwner } from "@/lib/server/rights";

function toItem(f: FollowUp) {
  return { id: f.id, messageId: f.messageId, subject: f.subject, to: f.to, sentAt: new Date(f.sentAt).toISOString(), dueAt: new Date(f.dueAt).toISOString(), status: f.status };
}

export const GET = authed(async ({ session }) => {
  return json({ items: (await listFollowUps(session.address)).map(toItem) });
});

/** `{ folder, uid, days }`: remind about a sent message if nobody has replied in that many days. */
export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ folder?: unknown; uid?: unknown; days?: unknown }>(request, 10_000);
  const folder = requireFolder(body.folder);
  const uid = requireUid(body.uid);
  const days = requireFollowUpDays(body.days);
  const sent = await imap(async (client) => {
    // Replies are looked for in the person's own Inbox, so this is for their own sent mail.
    if (folderOwner(client, folder)) throw new HttpError(400, "follow_up_own_mailbox", "Reminders work for messages in your own mailbox only.");
    return locked(client, folder, async () => {
      const row = await client.fetchOne(String(uid), { uid: true, envelope: true, internalDate: true }, { uid: true });
      if (!row) throw new HttpError(404, "message_not_found", "That message is no longer in this folder.");
      return row;
    });
  });
  const env = sent.envelope ?? {};
  const date = env.date ? new Date(env.date) : sent.internalDate ? new Date(sent.internalDate) : new Date();
  const now = Date.now();
  const dueAt = dueAfterDays(days, now);
  await rememberCredential(session, dueAt + WATCH_AFTER_DUE_MS);
  const item = await createFollowUp(session.address, {
    messageId: env.messageId ?? "",
    subject: env.subject ?? "",
    to: [...(env.to ?? []), ...(env.cc ?? [])].map((a) => a.address ?? "").filter(Boolean),
    sentAt: Number.isNaN(date.getTime()) ? now : date.getTime(),
    dueAt,
  });
  return json(toItem(item), 201);
});

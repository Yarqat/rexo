import { refreshCredential, rememberCredential } from "@/lib/server/background-credential";
import { HttpError } from "@/lib/server/errors";
import { authed, json, readJson, requireFolder, requireFutureTime, requireUids } from "@/lib/server/http";
import { assertCanChange } from "@/lib/server/rights";
import { snoozeMessages, unsnoozeNow } from "@/lib/server/snooze/mail";
import { countSnoozed, getSnoozed, listSnoozed, MAX_SNOOZED, saveSnoozed, takeSnoozed } from "@/lib/server/snooze/store";
import { saveUndo } from "@/lib/server/undo/store";

const MIN_MS = 60 * 1000;
const MAX_MS = 365 * 24 * 60 * 60 * 1000;

/** The mailbox's snoozed messages, soonest first. */
export const GET = authed(async ({ session }) => {
  const records = await listSnoozed(session.address);
  await refreshCredential(session).catch(() => {});
  return json({
    items: records.map((r) => ({ uid: r.uid, until: new Date(r.until).toISOString(), subject: r.subject, from: r.from, date: r.date })),
  });
});

/** Moves messages to Snoozed until a time; they come back to the Inbox, unread, when it arrives. */
export const POST = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ folder?: unknown; uids?: unknown; until?: unknown }>(request, 100_000);
  const folder = requireFolder(body.folder);
  const uids = requireUids(body.uids);
  const until = requireFutureTime(body.until, "until", MIN_MS, MAX_MS);
  if ((await countSnoozed(session.address)) + uids.length > MAX_SNOOZED) {
    throw new HttpError(409, "too_many_snoozed", `At most ${MAX_SNOOZED.toLocaleString("en")} messages can be snoozed at once.`);
  }

  const outcome = await imap(async (client) => {
    const owner = await assertCanChange(session.address, client, folder);
    // The Snoozed folder and the return to the Inbox are the person's own; webmail never creates folders in someone else's mailbox.
    if (owner) throw new HttpError(400, "snooze_own_mailbox", "Snooze works in your own mailbox only. Move the messages there first.");
    return snoozeMessages(client, folder, uids, until, (uid) => getSnoozed(session.address, uid));
  });
  // The password first: a record must never be due without a way to sign in for it.
  await rememberCredential(session, until);
  await saveSnoozed(session.address, outcome.records);
  const undoId = outcome.undo ? await saveUndo(session.address, outcome.undo) : undefined;
  return json({ items: outcome.records.map((r) => ({ uid: r.uid, until: new Date(r.until).toISOString() })), ...(undoId ? { undoId } : {}) });
});

/** Brings snoozed messages back to the Inbox now, as they are. */
export const DELETE = authed(async ({ request, session, imap }) => {
  const body = await readJson<{ uids?: unknown }>(request, 100_000);
  const uids = requireUids(body.uids);
  // Taken first, in one step each, so the worker cannot move them at the same time.
  await takeSnoozed(session.address, uids);
  const affected = await imap((client) => unsnoozeNow(client, uids));
  return json({ affected });
});

import type { FetchMessageObject, ImapFlow } from "imapflow";
import { HttpError } from "../errors";
import { assertWritable, folderForRole, locked, missingKeyword, SNOOZED_KEYWORD, uidsByMessageId } from "../imap";
import { normaliseMessageId } from "../threading";
import type { UndoPlan } from "../undo/plan";
import type { SnoozeRecord } from "./store";

/**
 * Snoozing on the mail server: messages move to the person's own "Snoozed"
 * folder (created when missing, without a special-use flag) and back to the
 * Inbox when due. Moving keeps the message, its flags and its labels intact.
 */

export const SNOOZED_FOLDER = "Snoozed";

/** The person's Snoozed folder, created and subscribed the first time it is needed. */
export async function ensureSnoozedFolder(client: ImapFlow): Promise<string> {
  const entries = await client.list();
  if (entries.some((e) => e.path === SNOOZED_FOLDER)) return SNOOZED_FOLDER;
  await client.mailboxCreate(SNOOZED_FOLDER);
  await Promise.resolve()
    .then(() => client.mailboxSubscribe(SNOOZED_FOLDER))
    .catch(() => false);
  return SNOOZED_FOLDER;
}

function recordFrom(row: FetchMessageObject, uid: number, uidValidity: string, until: number, origin: string): SnoozeRecord {
  const env = row.envelope ?? {};
  const from = (env.from ?? []).find((a) => a.address);
  const date = env.date ? new Date(env.date) : row.internalDate ? new Date(row.internalDate) : null;
  return {
    uid,
    uidValidity,
    messageId: normaliseMessageId(env.messageId),
    until,
    origin,
    subject: (env.subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 300),
    from: { name: (from?.name ?? "").trim().slice(0, 200), address: (from?.address ?? "").slice(0, 320) },
    date: date && !Number.isNaN(date.getTime()) ? date.toISOString() : "",
  };
}

export interface SnoozeOutcome {
  records: SnoozeRecord[];
  undo: UndoPlan | null;
}

/**
 * Moves messages to Snoozed and works out their records. Messages already in
 * Snoozed only get a new time. `previous` gives the origin of messages
 * snoozed again, so they still go back where they came from.
 */
export async function snoozeMessages(
  client: ImapFlow,
  folder: string,
  uids: number[],
  until: number,
  previous: (uid: number) => Promise<SnoozeRecord | null> = async () => null,
): Promise<SnoozeOutcome> {
  const snoozed = await ensureSnoozedFolder(client);
  const query = { uid: true, envelope: true, internalDate: true } as const;

  if (folder === snoozed) {
    const { rows, validity } = await locked(client, snoozed, async () => {
      assertWritable(client);
      return { rows: await client.fetchAll(uids, query, { uid: true }), validity: String(client.mailbox ? client.mailbox.uidValidity : "") };
    });
    if (rows.length === 0) throw new HttpError(404, "message_not_found", "Those messages are no longer in this folder.");
    const records: SnoozeRecord[] = [];
    for (const row of rows) records.push(recordFrom(row, row.uid, validity, until, (await previous(row.uid))?.origin ?? "INBOX"));
    return { records, undo: null };
  }

  const { rows, moved } = await locked(client, folder, async () => {
    assertWritable(client);
    const rows = await client.fetchAll(uids, query, { uid: true });
    if (rows.length === 0) throw new HttpError(404, "message_not_found", "Those messages are no longer in this folder. They may have been moved or deleted.");
    const moved = await client.messageMove(
      rows.map((r) => r.uid),
      snoozed,
      { uid: true },
    );
    return { rows, moved };
  });
  if (!moved) throw new HttpError(400, "move_failed", "The messages could not be snoozed. Reload the folder and try again.");

  // Without UIDPLUS the server does not say where the messages went; find them by Message-ID.
  const uidMap =
    moved.uidMap ??
    (await uidsByMessageId(client, snoozed, new Map(rows.filter((r) => r.envelope?.messageId).map((r) => [r.uid, r.envelope!.messageId!]))));
  const newUids = rows.map((r) => uidMap.get(r.uid)).filter((u): u is number => typeof u === "number" && u > 0);
  const validity = await locked(client, snoozed, async () => {
    // Snoozed again after coming back: it is not "back from snooze" while it waits.
    if (newUids.length > 0) await client.messageFlagsRemove(newUids, [SNOOZED_KEYWORD], { uid: true }).catch(() => false);
    return String(moved.uidValidity ?? (client.mailbox ? client.mailbox.uidValidity : ""));
  });

  const records = rows.flatMap((row) => {
    const uid = uidMap.get(row.uid);
    return uid ? [recordFrom(row, uid, validity, until, folder)] : [];
  });
  const undo: UndoPlan | null = newUids.length > 0 ? { kind: "unsnooze", folder: snoozed, uids: [...new Set(newUids)].sort((a, b) => a - b), target: folder } : null;
  return { records, undo };
}

export interface ReturnOutcome {
  /** Records whose message was moved back. */
  returned: SnoozeRecord[];
  /** Records whose message is no longer in Snoozed. */
  gone: SnoozeRecord[];
}

/**
 * Brings due messages back to the Inbox, unread and marked "back from
 * snooze". Each record's message is checked to still be the same one (by
 * Message-ID) and looked up again if the folder was rebuilt. Repeating this
 * is harmless: a message already back is simply not found.
 */
export async function returnFromSnooze(client: ImapFlow, records: SnoozeRecord[]): Promise<ReturnOutcome> {
  if (records.length === 0) return { returned: [], gone: [] };
  const inbox = await folderForRole(client, "inbox");
  try {
    return await locked(client, SNOOZED_FOLDER, async () => {
      const validity = String(client.mailbox ? client.mailbox.uidValidity : "");
      const rows = await client.fetchAll(
        records.map((r) => r.uid),
        { uid: true, envelope: true },
        { uid: true },
      );
      const idOf = new Map(rows.map((r) => [r.uid, normaliseMessageId(r.envelope?.messageId)]));
      const found = new Map<SnoozeRecord, number>();
      for (const record of records) {
        const sameUid = record.uidValidity === validity && idOf.has(record.uid) && (record.messageId === "" || idOf.get(record.uid) === record.messageId);
        if (sameUid) {
          found.set(record, record.uid);
        } else if (record.messageId) {
          const hits = (await client.search({ header: { "message-id": `<${record.messageId}>` } }, { uid: true })) || [];
          if (hits.length > 0) found.set(record, Math.max(...hits));
        }
      }
      const uids = [...new Set(found.values())];
      if (uids.length > 0) {
        await client.messageFlagsRemove(uids, ["\\Seen"], { uid: true });
        await client.messageFlagsAdd(uids, [SNOOZED_KEYWORD], { uid: true });
        // Bringing the mail back matters more than the "back from snooze" mark, so a folder that
        // cannot hold another keyword still gets its messages back, unread; the gap is logged, not hidden.
        const unmarked = await missingKeyword(client, uids, SNOOZED_KEYWORD);
        if (unmarked.length > 0) console.warn(`[webmail] snooze: Snoozed folder could not hold ${SNOOZED_KEYWORD} on ${unmarked.length} message(s); returned without the mark.`);
        await client.messageMove(uids, inbox, { uid: true });
      }
      return { returned: records.filter((r) => found.has(r)), gone: records.filter((r) => !found.has(r)) };
    });
  } catch (err) {
    // No Snoozed folder at all: nothing of it is left to bring back.
    if (err instanceof HttpError && err.code === "folder_not_found") return { returned: [], gone: records };
    throw err;
  }
}

/** Moves messages from Snoozed back to the Inbox at once, as they are (the person asked). Returns how many moved. */
export async function unsnoozeNow(client: ImapFlow, uids: number[]): Promise<number> {
  const inbox = await folderForRole(client, "inbox");
  try {
    return await locked(client, SNOOZED_FOLDER, async () => {
      const present = (await client.fetchAll(uids, { uid: true }, { uid: true })).map((r) => r.uid);
      if (present.length === 0) return 0;
      await client.messageMove(present, inbox, { uid: true });
      return present.length;
    });
  } catch (err) {
    if (err instanceof HttpError && err.code === "folder_not_found") return 0;
    throw err;
  }
}

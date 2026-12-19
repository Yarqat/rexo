import { HttpError } from "./errors";
import { KEY_PREFIX, redis } from "./redis";

/**
 * Private notes on messages, kept per mailbox in Redis and keyed by the
 * message's Message-ID, so a note follows the message between folders. They
 * never reach the mail server or anyone else.
 */

export const MAX_NOTE_LENGTH = 2000;
export const MAX_NOTES = 5000;

const key = (address: string) => `${KEY_PREFIX}notes:${address.toLowerCase()}`;

/** A Message-ID as the list shows it (without angle brackets), checked for shape. */
export function cleanNoteMessageId(value: unknown): string {
  const id = typeof value === "string" ? value.trim().replace(/^<|>$/g, "") : "";
  if (!id || id.length > 250 || /[\s<>\u0000-\u001f\u007f]/.test(id)) {
    throw new HttpError(400, "invalid_message_id", "That message cannot have a note.");
  }
  return id;
}

interface Stored {
  note: string;
  updatedAt: number;
}

export async function getNote(address: string, messageId: string): Promise<{ note: string | null; updatedAt?: string }> {
  const raw = await redis().hget(key(address), messageId);
  if (!raw) return { note: null };
  try {
    const s = JSON.parse(raw) as Stored;
    return { note: s.note, updatedAt: new Date(s.updatedAt).toISOString() };
  } catch {
    return { note: null };
  }
}

// KEYS: hash.  ARGV: field, json, max.  A new note only while there is room; changing one always works.
const PUT = `
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 and redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return 1
`;

/** Saves a note; an empty one deletes it. */
export async function putNote(address: string, messageId: string, input: unknown, now = Date.now()): Promise<{ note: string | null; updatedAt?: string }> {
  if (typeof input !== "string") throw new HttpError(400, "invalid_note", "The note must be text.", { note: "Write a note." });
  const note = input.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (note.length > MAX_NOTE_LENGTH) {
    throw new HttpError(400, "invalid_note", `Keep the note under ${MAX_NOTE_LENGTH.toLocaleString("en")} characters.`, { note: "Make the note shorter." });
  }
  if (!note) {
    await redis().hdel(key(address), messageId);
    return { note: null };
  }
  const stored: Stored = { note, updatedAt: now };
  if (Number(await redis().eval(PUT, 1, key(address), messageId, JSON.stringify(stored), String(MAX_NOTES))) !== 1) {
    throw new HttpError(409, "too_many_notes", `You can keep at most ${MAX_NOTES.toLocaleString("en")} notes. Delete some first.`);
  }
  return { note, updatedAt: new Date(now).toISOString() };
}

/** Which of these Message-IDs have a note: one Redis call for a whole page. */
export async function notesPresent(address: string, messageIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(messageIds.filter(Boolean))];
  if (ids.length === 0) return new Set();
  const values = await redis().hmget(key(address), ...ids);
  return new Set(ids.filter((_id, i) => values[i] !== null));
}

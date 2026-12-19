import type { ImapFlow } from "imapflow";
import { randomToken } from "./crypto";
import { HttpError } from "./errors";
import { locked } from "./imap";
import { changeReserved, loadReserved } from "./mail-rules/service";
import { cleanBlockValue, isMuteMessageId, MAX_BLOCKS, MAX_MUTES, type BlockEntry, type MuteEntry } from "./mail-rules/sieve";
import { readHeader } from "./mime";
import { normaliseMessageId, parseMessageIds } from "./threading";

/**
 * Mute a conversation and block a sender. Both are rules in the reserved
 * section of webmail's one filter script, so they also work for mail read
 * in a phone app. Each entry has an id; deleting it is the undo.
 */

interface Session {
  address: string;
  password: string;
}

export interface MuteItem {
  id: string;
  messageId: string;
  subject: string;
  createdAt: string;
}

export interface BlockItem {
  id: string;
  value: string;
  createdAt: string;
}

const toMute = (m: MuteEntry): MuteItem => ({ id: m.id, messageId: m.messageId, subject: m.subject, createdAt: new Date(m.createdAt).toISOString() });
const toBlock = (b: BlockEntry): BlockItem => ({ id: b.id, value: b.value, createdAt: new Date(b.createdAt).toISOString() });
const ENTRY_ID = /^[A-Za-z0-9_-]{1,40}$/;

export function isEntryId(value: unknown): value is string {
  return typeof value === "string" && ENTRY_ID.test(value);
}

/** The conversation a message belongs to: the first of its References, else what it replies to, else itself. */
export async function conversationRoot(client: ImapFlow, folder: string, uid: number): Promise<{ messageId: string; subject: string }> {
  return locked(client, folder, async () => {
    const row = await client.fetchOne(String(uid), { uid: true, envelope: true, headers: ["references"] }, { uid: true });
    if (!row) throw new HttpError(404, "message_not_found", "That message is no longer in this folder.");
    const refs = parseMessageIds(readHeader(row.headers, "references"));
    const root = refs[0] || normaliseMessageId(row.envelope?.inReplyTo) || normaliseMessageId(row.envelope?.messageId);
    if (!root || !isMuteMessageId(root)) throw new HttpError(400, "cannot_mute", "This conversation cannot be muted: its messages carry no usable Message-ID.");
    return { messageId: root, subject: (row.envelope?.subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200) };
  });
}

export async function listMutes(session: Session): Promise<MuteItem[]> {
  return (await loadReserved(session)).mutes.map(toMute);
}

export async function listBlocks(session: Session): Promise<BlockItem[]> {
  return (await loadReserved(session)).blocks.map(toBlock);
}

export async function addMute(session: Session, root: { messageId: string; subject: string }, now = Date.now()): Promise<MuteItem> {
  let entry: MuteEntry | undefined;
  await changeReserved(session, ({ mutes, blocks }) => {
    entry = mutes.find((m) => m.messageId === root.messageId);
    if (entry) return { mutes, blocks };
    if (mutes.length >= MAX_MUTES) throw new HttpError(409, "too_many_mutes", `You can mute at most ${MAX_MUTES} conversations. Unmute some first.`);
    entry = { id: randomToken(9), messageId: root.messageId, subject: root.subject, createdAt: now };
    return { mutes: [...mutes, entry], blocks };
  });
  return toMute(entry!);
}

export async function addBlock(session: Session, raw: unknown, now = Date.now()): Promise<BlockItem> {
  const value = cleanBlockValue(raw);
  if (!value) throw new HttpError(400, "invalid_address", "Enter an address such as someone@example.com, or @example.com for a whole domain.", { address: "Enter an address or @domain." });
  const me = session.address.toLowerCase();
  if (value === me || value === me.slice(me.lastIndexOf("@"))) throw new HttpError(400, "cannot_block_self", "You cannot block your own address or domain.");
  let entry: BlockEntry | undefined;
  await changeReserved(session, ({ mutes, blocks }) => {
    entry = blocks.find((b) => b.value === value);
    if (entry) return { mutes, blocks };
    if (blocks.length >= MAX_BLOCKS) throw new HttpError(409, "too_many_blocks", `You can block at most ${MAX_BLOCKS} senders. Unblock some first.`);
    entry = { id: randomToken(9), value, createdAt: now };
    return { mutes, blocks: [...blocks, entry] };
  });
  return toBlock(entry!);
}

export async function removeMute(session: Session, id: string): Promise<boolean> {
  let found = false;
  await changeReserved(session, ({ mutes, blocks }) => {
    found = mutes.some((m) => m.id === id);
    return { mutes: mutes.filter((m) => m.id !== id), blocks };
  });
  return found;
}

export async function removeBlock(session: Session, id: string): Promise<boolean> {
  let found = false;
  await changeReserved(session, ({ mutes, blocks }) => {
    found = blocks.some((b) => b.id === id);
    return { mutes, blocks: blocks.filter((b) => b.id !== id) };
  });
  return found;
}

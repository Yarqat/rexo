import type { ImapFlow, MessageAddressObject } from "imapflow";
import { folderForRole } from "../imap";
import { isEmail } from "./sieve";

/** How many recent sent messages are read, and how many addresses are kept. */
const MESSAGES = 1000;
const ADDRESSES = 1000;

/**
 * The people this mailbox has written to, newest first, from the To and Cc
 * of its most recent sent messages. Used for "only reply to people I have
 * written to"; the list is taken again every time the automatic reply is
 * saved.
 */
export async function gatherContacts(client: ImapFlow, own: string[]): Promise<string[]> {
  const sent = await folderForRole(client, "sent");
  const skip = new Set(own.map((a) => a.toLowerCase()));
  const lock = await client.getMailboxLock(sent, { readOnly: true });
  const perMessage: string[][] = [];
  try {
    const exists = client.mailbox ? client.mailbox.exists : 0;
    if (!exists) return [];
    const first = Math.max(1, exists - MESSAGES + 1);
    for await (const msg of client.fetch(`${first}:*`, { envelope: true })) {
      const people: MessageAddressObject[] = [...(msg.envelope?.to ?? []), ...(msg.envelope?.cc ?? [])];
      perMessage.push(people.map((p) => (p.address ?? "").trim().toLowerCase()));
    }
  } finally {
    lock.release();
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const addresses of perMessage.reverse()) {
    for (const address of addresses) {
      if (!address || seen.has(address) || skip.has(address) || !isEmail(address)) continue;
      seen.add(address);
      out.push(address);
      if (out.length >= ADDRESSES) return out;
    }
  }
  return out;
}

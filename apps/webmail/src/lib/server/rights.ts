import type { ImapFlow } from "imapflow";
import { parseSharedPath, type AccessibleMailbox } from "@/lib/shared/sharing";
import { HttpError } from "./errors";
import { sharedPrefixes } from "./imap";
import { internalApi } from "./internal-api";

/**
 * Who may change messages in a folder. The person's own folders are always
 * theirs to change. For another mailbox's folders (a shared mailbox or a
 * colleague's), the API says whether the person was given write access; the
 * mail server enforces its ACL as well, but Dovecot quietly ignores some
 * changes it does not allow (keywords among them), so labels and snooze ask
 * first instead of appearing to work.
 */

export type FetchMailboxes = (address: string) => Promise<AccessibleMailbox[]>;

const fromApi: FetchMailboxes = async (address) => {
  const result = await internalApi<{ items?: unknown }>(address, "/sharing/mailboxes");
  return Array.isArray(result?.items) ? (result.items as AccessibleMailbox[]) : [];
};

/** The other mailbox a folder belongs to, or null for the person's own folders. */
export function folderOwner(client: Pick<ImapFlow, "namespaces">, folder: string): string | null {
  const other = client.namespaces?.other;
  const delimiter = (Array.isArray(other) ? other[0]?.delimiter : undefined) || "/";
  const shared = parseSharedPath(folder, sharedPrefixes(client), delimiter);
  if (!shared) return null;
  // The namespace's own container belongs to nobody and holds no messages.
  if (!shared.owner) throw new HttpError(400, "invalid_folder", "That folder cannot hold messages. Choose another one.");
  return shared.owner;
}

/**
 * Throws unless the person may change messages in `folder`. Returns the owner
 * of another mailbox's folder, or null for their own. When the API cannot be
 * asked, another mailbox's folder is refused: these are new kinds of changes,
 * and refusing is the safe answer.
 */
export async function assertCanChange(address: string, client: Pick<ImapFlow, "namespaces">, folder: string, fetchMailboxes: FetchMailboxes = fromApi): Promise<string | null> {
  const owner = folderOwner(client, folder);
  if (!owner) return null;
  let mailboxes: AccessibleMailbox[];
  try {
    mailboxes = await fetchMailboxes(address);
  } catch {
    throw new HttpError(503, "rights_unavailable", "Webmail cannot check your access to this mailbox right now. Try again in a moment.");
  }
  const info = mailboxes.find((m) => typeof m?.address === "string" && m.address.toLowerCase() === owner);
  if (!info || info.rights?.write !== true) {
    throw new HttpError(403, "read_only", "You can only read this mailbox, so its messages cannot be changed.");
  }
  return owner;
}

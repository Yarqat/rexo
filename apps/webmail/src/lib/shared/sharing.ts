/**
 * Shared mailboxes, delegation, send-as identities and group moderation:
 * the shapes webmail's own routes return (mirroring the API's internal
 * routes) and the pure helpers both the server and the browser use.
 */
import type { Folder } from "./types";

export interface Rights {
  read: boolean;
  write: boolean;
  sendAs: boolean;
  sendOnBehalf: boolean;
}

export type IdentityKind = "own" | "alias" | "send_as" | "on_behalf";

/** An address the signed-in person may put in From. */
export interface Identity {
  address: string;
  displayName: string;
  kind: IdentityKind;
}

/** A shared mailbox, or a colleague's mailbox, this person can open. */
export interface AccessibleMailbox {
  address: string;
  displayName: string;
  shared: boolean;
  rights: Rights;
}

export interface Delegate {
  mailboxId: string;
  address: string;
  displayName: string;
  read: boolean;
  sendOnBehalf: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface HeldMessage {
  id: string;
  groupId: string;
  groupAddress: string;
  sender: string;
  from: string;
  subject: string;
  size: number;
  arrivedAt: string | null;
}

export interface ModerationGroup {
  id: string;
  address: string;
  name: string;
}

export interface ModerationQueue {
  groups: ModerationGroup[];
  items: HeldMessage[];
}

/** Where the browser asks for the mailboxes it can open; one key so every view shares one request. */
export const SHARED_MAILBOXES_KEY = "/mailapi/sharing/mailboxes";

export interface SharedPath {
  /** The other mailbox's address; "" for the namespace's own top-level container. */
  owner: string;
  /** The folder holding that mailbox's folders, e.g. "Shared/support@example.org". */
  ownerRoot: string;
  /** The path inside that mailbox, e.g. "INBOX" or "Projects/2026"; "" for the container itself. */
  rest: string;
}

/**
 * Splits a folder path in the shared namespace ("Shared/support@example.org/INBOX")
 * into the mailbox it belongs to and the folder inside it. Returns null for the
 * person's own folders. `prefixes` are the "other users" namespace prefixes
 * the server announced, each ending in the delimiter.
 */
export function parseSharedPath(path: string, prefixes: string[], delimiter: string): SharedPath | null {
  for (const prefix of prefixes) {
    if (!prefix) continue;
    const bare = delimiter && prefix.endsWith(delimiter) ? prefix.slice(0, -delimiter.length) : prefix;
    if (path === bare) return { owner: "", ownerRoot: bare, rest: "" };
    if (!path.startsWith(prefix)) continue;
    const tail = path.slice(prefix.length);
    if (!tail) return { owner: "", ownerRoot: bare, rest: "" };
    const cut = delimiter ? tail.indexOf(delimiter) : -1;
    const owner = cut === -1 ? tail : tail.slice(0, cut);
    const rest = cut === -1 ? "" : tail.slice(cut + delimiter.length);
    return { owner: owner.toLowerCase(), ownerRoot: `${prefix}${owner}`, rest };
  }
  return null;
}

export interface SharedFolderGroup {
  owner: string;
  ownerRoot: string;
  /** Display name of the mailbox, or its address when the name is not known. */
  label: string;
  shared: boolean;
  /** Null when the API could not say; the mail server still enforces the real rights. */
  rights: Rights | null;
  folders: Folder[];
}

/**
 * The person's own folders, and one group per other mailbox they can open,
 * labelled from the API's list. Containers of the shared namespace are left
 * out; a mailbox whose folders the server lists but the API does not know
 * still appears, under its address, so nothing the person can open is hidden.
 */
export function groupFolders(folders: Folder[], mailboxes: AccessibleMailbox[]): { own: Folder[]; shared: SharedFolderGroup[] } {
  const own: Folder[] = [];
  const groups = new Map<string, SharedFolderGroup>();
  const known = new Map(mailboxes.map((m) => [m.address.toLowerCase(), m]));
  for (const folder of folders) {
    // The namespace's own top-level container ("Shared") holds nothing to open.
    if (!folder.owner && folder.ownerRoot) continue;
    if (!folder.owner) {
      own.push(folder);
      continue;
    }
    // The container named after the mailbox carries no messages; its folders are listed below it.
    if (!folder.ownerRoot || folder.path === folder.ownerRoot) continue;
    let group = groups.get(folder.owner);
    if (!group) {
      const info = known.get(folder.owner);
      group = {
        owner: folder.owner,
        ownerRoot: folder.ownerRoot,
        label: info?.displayName || folder.owner,
        shared: info?.shared ?? false,
        rights: info?.rights ?? null,
        folders: [],
      };
      groups.set(folder.owner, group);
    }
    group.folders.push(folder);
  }
  const shared = [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
  return { own, shared };
}

/** Whether moving or deleting messages in this folder is allowed, as far as webmail knows. */
export function canChangeFolder(folder: Pick<Folder, "owner"> | undefined, mailboxes: AccessibleMailbox[] | undefined): boolean {
  if (!folder?.owner) return true;
  const info = mailboxes?.find((m) => m.address.toLowerCase() === folder.owner);
  // Unknown: let the mail server decide and explain.
  return info ? info.rights.write : true;
}

/** How a From choice is described in the compose window. */
export function identityLabel(identity: Identity): string {
  const who = identity.displayName ? `${identity.displayName} <${identity.address}>` : identity.address;
  return identity.kind === "on_behalf" ? `${who} (on behalf)` : who;
}

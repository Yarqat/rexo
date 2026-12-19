/**
 * Plain helpers for shared mailboxes, delegation and groups: how rights
 * combine, how they are described, and how the allowed-senders box is read.
 */

import type { Rights, SenderPolicy } from "./api/types";
import { checkDomainName, checkEmail, parseAddressList, type Check } from "./validate";

export type RightKey = keyof Rights;

export const NO_RIGHTS: Rights = { read: false, write: false, sendAs: false, sendOnBehalf: false };

export const RIGHT_INFO: { key: RightKey; label: string; help: string }[] = [
  { key: "read", label: "Read", help: "Open the mailbox, read messages, mark them read or unread and flag them." },
  { key: "write", label: "Organise", help: "Move and delete messages and manage folders. Includes reading." },
  { key: "sendAs", label: "Send as", help: "Send mail that looks as if the mailbox itself sent it." },
  { key: "sendOnBehalf", label: "Send on behalf", help: "Send from the mailbox's address, with the person's own name shown as the sender." },
];

/**
 * Applies one change and keeps the combination valid: organising needs
 * reading, so turning on "Organise" turns on "Read", and turning off "Read"
 * turns off "Organise".
 */
export function setRight(rights: Rights, key: RightKey, value: boolean): Rights {
  const next = { ...rights, [key]: value };
  if (key === "write" && value) next.read = true;
  if (key === "read" && !value) next.write = false;
  return next;
}

export function hasAnyRight(rights: Rights): boolean {
  return rights.read || rights.write || rights.sendAs || rights.sendOnBehalf;
}

/** A short line such as "Read, send as". */
export function describeRights(rights: Rights): string {
  const parts: string[] = [];
  if (rights.write) parts.push("Read and organise");
  else if (rights.read) parts.push("Read");
  if (rights.sendAs) parts.push("send as");
  if (rights.sendOnBehalf) parts.push("send on behalf");
  if (parts.length === 0) return "No access";
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const SENDER_POLICY_INFO: { value: SenderPolicy; label: string; help: string }[] = [
  { value: "organization", label: "People in this organisation", help: "Any mailbox in this organisation can send to the group. Mail from outside is refused." },
  { value: "members", label: "Members only", help: "Only the group's own members can send to it. Everyone else is refused." },
  { value: "list", label: "Only the people you list", help: "Only the addresses or domains you enter below can send to it." },
  { value: "anyone", label: "Anyone", help: "Anyone can send to the group, including people outside your organisation." },
];

export function senderPolicyLabel(policy: SenderPolicy): string {
  return SENDER_POLICY_INFO.find((info) => info.value === policy)?.label ?? policy;
}

/** The allowed-senders box: full addresses or "@domain" entries, one per line or separated by commas. */
export function parseSenderList(value: string): string[] {
  return parseAddressList(value);
}

export function checkSenderList(value: string, required: boolean): Check {
  const list = parseSenderList(value);
  if (list.length === 0) return required ? "Enter at least one address or domain that may send to this group." : null;
  for (const entry of list) {
    if (entry.startsWith("@")) {
      if (checkDomainName(entry.slice(1)) !== null) return `"${entry}" is not a valid domain. Write it as @example.com.`;
    } else if (checkEmail(entry) !== null) {
      return `"${entry}" is not a full email address or a domain like @example.com.`;
    }
  }
  return null;
}

/** A box of member or moderator addresses; empty is allowed. */
export function checkOptionalAddressList(value: string): Check {
  const list = parseAddressList(value);
  const bad = list.find((address) => checkEmail(address) !== null);
  return bad ? `"${bad}" is not a full email address.` : null;
}

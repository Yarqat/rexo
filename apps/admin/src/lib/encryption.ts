import type { EncryptionChoice, MailboxEncryption, OrganizationEncryption } from "./api/types";

/*
 * Encrypted storage in the admin panel: the words and tones shown for a
 * mailbox, kept apart from the components so they can be tested.
 */

export type PillTone = "brand" | "warn" | "neutral";

export interface EncryptionPill {
  label: string;
  tone: PillTone;
  /** A sentence for a tooltip or the Manage dialog. */
  hint: string;
}

export function encryptionPill(encryption: MailboxEncryption): EncryptionPill {
  switch (encryption.state) {
    case "on":
      return {
        label: "Encrypted",
        tone: "brand",
        hint: encryption.recoveryKeySaved
          ? "New mail is stored encrypted with this person's own key. They saved a recovery key."
          : "New mail is stored encrypted with this person's own key. They have not confirmed saving a recovery key yet.",
      };
    case "waiting":
      return {
        label: "Waiting for first sign-in",
        tone: "warn",
        hint: "Will be encrypted after the person's next sign-in to webmail. Mail that arrives before then is stored unencrypted.",
      };
    case "locked":
      return {
        label: "Needs recovery key",
        tone: "warn",
        hint: "The password was reset, so the encrypted mail stays unreadable until the person enters their recovery key in webmail.",
      };
    default:
      return encryption.keys
        ? { label: "Off", tone: "neutral", hint: "New mail is stored unencrypted. Mail stored while encryption was on stays encrypted and readable by its owner." }
        : { label: "Off", tone: "neutral", hint: "Mail is stored unencrypted." };
  }
}

export const ENCRYPTION_CHOICES: Array<{ value: EncryptionChoice; label: string }> = [
  { value: "organization", label: "Follow the organisation" },
  { value: "on", label: "On for this mailbox" },
  { value: "off", label: "Off for this mailbox" },
];

/** A reset of this mailbox's password needs the address typed to confirm. */
export function resetNeedsConfirmation(encryption: MailboxEncryption): boolean {
  return encryption.keys;
}

/** The typed confirmation matches the address (any case, surrounding spaces ignored). */
export function confirmsAddress(typed: string, address: string): boolean {
  return typed.trim().toLowerCase() === address.toLowerCase();
}

/** One line about the organisation's mailboxes, e.g. "3 of 5 mailboxes encrypted · 2 waiting for first sign-in". */
export function organizationCountsLine(setting: OrganizationEncryption): string {
  const { mailboxes, on, waiting, locked } = setting.counts;
  if (mailboxes === 0) return "No mailboxes yet.";
  const parts = [`${on} of ${mailboxes} ${mailboxes === 1 ? "mailbox" : "mailboxes"} encrypted`];
  if (waiting > 0) parts.push(`${waiting} waiting for first sign-in`);
  if (locked > 0) parts.push(`${locked} ${locked === 1 ? "needs" : "need"} a recovery key`);
  return parts.join(" · ");
}

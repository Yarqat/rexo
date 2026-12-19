/**
 * Encrypted storage, as webmail shows it. The API decides everything; these
 * are the shapes it answers with, plus a few small helpers the screens and
 * tests share.
 */

/**
 * `on`: new mail is encrypted with your own key. `waiting`: switched on, your
 * keys are made when you next sign in. `locked`: your administrator reset
 * your password, so only your recovery key can open your encrypted mail.
 * `off`: not switched on.
 */
export type EncryptionState = "on" | "waiting" | "locked" | "off";

export interface ExistingMailJob {
  id: string;
  state: "running" | "finished" | "failed" | "cancelled";
  detail: string;
  total: number | null;
  done: number;
  partial: boolean;
  startedAt: string;
  finishedAt: string | null;
}

export interface EncryptionStatus {
  state: EncryptionState;
  choice: "organization" | "on" | "off";
  enabled: boolean;
  keys: boolean;
  locked: boolean;
  recoveryKeySaved: boolean;
  existingMail: ExistingMailJob | null;
  /** Messages still stored unencrypted, when the server could count them (only asked for in settings). */
  unencryptedMessages: number | null;
  /** A recovery key made for you that you have not confirmed saving yet. Shown until you confirm. */
  recoveryKey?: string;
}

/** The status webmail assumes when the server has no encrypted storage to talk about. */
export const NO_ENCRYPTION: EncryptionStatus = {
  state: "off",
  choice: "organization",
  enabled: false,
  keys: false,
  locked: false,
  recoveryKeySaved: false,
  existingMail: null,
  unencryptedMessages: null,
};

const RECOVERY_RE = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/;

/** True for a recovery key exactly as the server hands it out. */
export function isRecoveryKey(value: unknown): value is string {
  return typeof value === "string" && RECOVERY_RE.test(value);
}

/** The text of the file "Download" saves. Plain, so it prints and reads anywhere. */
export function recoveryKeyFile(address: string, key: string, now = new Date()): string {
  return [
    "Rexo.email recovery key",
    "",
    `Mailbox: ${address}`,
    `Recovery key: ${key}`,
    `Made: ${now.toISOString().slice(0, 10)}`,
    "",
    "Your mail on this server is stored encrypted with a key only your password opens.",
    "If an administrator ever resets your password, this recovery key is the only way",
    "to read that mail again. Keep it somewhere safe and private, away from this server.",
    "Only the newest recovery key you were shown works.",
    "",
  ].join("\n");
}

/** One plain sentence for each state, in the words the settings screen uses. */
export function encryptionSummary(status: Pick<EncryptionStatus, "state" | "keys">): { title: string; line: string } {
  switch (status.state) {
    case "on":
      return { title: "On", line: "New mail is stored encrypted with a key that only your password opens." };
    case "waiting":
      return {
        title: "Being set up",
        line: "Your organisation turned this on, but your keys are not made yet. Sign out and sign in again to finish setting it up.",
      };
    case "locked":
      return {
        title: "Locked",
        line: "Your password was reset by an administrator. Your encrypted mail stays unreadable until you enter your recovery key.",
      };
    default:
      return status.keys
        ? { title: "Off", line: "New mail is stored as it arrives. Mail stored while this was on stays encrypted and still opens with your password." }
        : { title: "Off", line: "Mail is stored on this server as it arrives. Your administrator decides whether to turn encrypted storage on." };
  }
}

/** The same rules the server applies to a new mailbox password, checked first so mistakes show at once. */
export function newPasswordProblem(next: string, repeat: string, current: string): { field: "newPassword" | "repeat"; message: string } | null {
  if (next.length < 10) return { field: "newPassword", message: "Use at least 10 characters." };
  if (new TextEncoder().encode(next).length > 72) return { field: "newPassword", message: "Use a password of 72 characters or fewer." };
  if (new Set(next).size < 4) return { field: "newPassword", message: "This password is too easy to guess. Mix more characters." };
  if (next === current) return { field: "newPassword", message: "Choose a password that is different from the current one." };
  if (next !== repeat) return { field: "repeat", message: "The two new passwords are not the same." };
  return null;
}

/** A file name such as rexo-recovery-key-hana-example.org.txt. */
export function recoveryKeyFileName(address: string): string {
  return `rexo-recovery-key-${address.toLowerCase().replace(/[^a-z0-9.-]+/g, "-")}.txt`;
}

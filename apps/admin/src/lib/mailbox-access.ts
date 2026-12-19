import type { Mailbox, MailboxUpdateInput } from "./api/types";

/**
 * A mailbox's access controls as the admin panel shows them: presets that
 * set several switches at once, and the status pills in the mailbox list.
 */

export type AccessSwitches = Pick<Mailbox, "loginWebmail" | "loginImap" | "loginSmtp" | "canReceive" | "canSend">;

export type AccessPresetId = "full" | "smtpOnly";

export interface AccessPreset {
  id: AccessPresetId;
  label: string;
  description: string;
  /** The switches the preset sets. Receiving is left as it is for "SMTP only": it is optional. */
  apply: (current: AccessSwitches) => MailboxUpdateInput;
}

export const ACCESS_PRESETS: AccessPreset[] = [
  {
    id: "full",
    label: "Full access",
    description: "Webmail, mail apps and sending from apps.",
    apply: () => ({ loginWebmail: true, loginImap: true, loginSmtp: true }),
  },
  {
    id: "smtpOnly",
    label: "SMTP only",
    description: "For a printer, scanner or app that only sends.",
    apply: (current) => ({ loginWebmail: false, loginImap: false, loginSmtp: true, ...(current.canSend ? {} : { canSend: true }) }),
  },
];

/** The preset the switches match right now, or null when they are set some other way. */
export function currentPreset(m: AccessSwitches): AccessPresetId | null {
  if (m.loginWebmail && m.loginImap && m.loginSmtp) return "full";
  if (!m.loginWebmail && !m.loginImap && m.loginSmtp && m.canSend) return "smtpOnly";
  return null;
}

export type AccessPill = { id: string; label: string; tone: "warn" | "sky" | "neutral" };

/**
 * Short labels for the list, most important first. Empty when nothing is
 * unusual (everything on).
 */
export function accessPills(m: Pick<Mailbox, "canLogin" | "canSend" | "loginWebmail" | "loginImap" | "loginSmtp" | "canReceive">): AccessPill[] {
  const pills: AccessPill[] = [];
  const signIn = m.canLogin && (m.loginWebmail || m.loginImap || m.loginSmtp);
  if (!signIn) pills.push({ id: "no-sign-in", label: "Sign-in blocked", tone: "warn" });
  else if (!m.loginWebmail && !m.loginImap && m.loginSmtp) pills.push({ id: "smtp-only", label: "SMTP only", tone: "sky" });
  else {
    const off = [!m.loginWebmail && "webmail", !m.loginImap && "mail apps", !m.loginSmtp && "sending from apps"].filter((v): v is string => Boolean(v));
    if (off.length > 0) pills.push({ id: "limited", label: `No ${joinWords(off)}`, tone: "neutral" });
  }
  if (!m.canSend) pills.push({ id: "no-send", label: "Sending blocked", tone: "warn" });
  if (!m.canReceive) pills.push({ id: "no-receive", label: "Receiving paused", tone: "warn" });
  return pills;
}

function joinWords(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

/** What a toast says after one switch was changed. */
export function accessChangeMessage(address: string, key: keyof AccessSwitches, on: boolean): string {
  switch (key) {
    case "loginWebmail":
      return on ? `${address} can sign in to webmail again.` : `Webmail sign-in is now off for ${address}.`;
    case "loginImap":
      return on ? `${address} can be used in mail apps again.` : `Mail apps can no longer sign in to ${address}.`;
    case "loginSmtp":
      return on ? `Apps can send as ${address} again.` : `Apps can no longer send through ${address}.`;
    case "canReceive":
      return on ? `${address} receives mail again.` : `${address} now refuses incoming mail.`;
    case "canSend":
      return on ? `${address} can send mail again.` : `Sending is now blocked for ${address}.`;
  }
}

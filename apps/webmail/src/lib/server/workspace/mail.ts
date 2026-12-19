import type { ImapFlow } from "imapflow";
import MailComposer from "nodemailer/lib/mail-composer";
import type { Person } from "@/lib/shared/workspace";
import { sendMessage, type BuiltMessage } from "../compose";
import { randomToken } from "../crypto";
import { appendMessage, folderForRole } from "../imap";
import { loadSettings } from "../settings";

export interface CalendarMail {
  to: Person[];
  subject: string;
  text: string;
  ics: string;
  method: "REQUEST" | "REPLY" | "CANCEL";
}

export type ImapRunner = <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;

/**
 * Builds a message carrying a calendar part, the way calendar apps expect
 * it: a text/calendar alternative with the scheduling method, next to a
 * short plain-text explanation.
 */
export async function buildCalendarMessage(from: Person, mail: CalendarMail, now = new Date()): Promise<BuiltMessage> {
  const domain = from.email.slice(from.email.lastIndexOf("@") + 1);
  const messageId = `<${randomToken(18)}@${domain}>`;
  const composer = new MailComposer({
    from: { name: from.name, address: from.email },
    to: mail.to.map((p) => ({ name: p.name, address: p.email })),
    subject: mail.subject.replace(/[\r\n]+/g, " ").slice(0, 900),
    messageId,
    date: now,
    text: mail.text,
    icalEvent: { method: mail.method, content: mail.ics, filename: "invite.ics" },
    xMailer: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const raw = await composer.compile().build();
  return { stored: raw, wire: raw, from: from.email, recipients: mail.to.map((p) => p.email), messageId, uploads: [] };
}

/** Sends calendar mail from the signed-in address and keeps a copy in Sent when it can. */
export async function sendCalendarMail(session: { address: string; password: string }, imap: ImapRunner, mail: CalendarMail): Promise<void> {
  if (mail.to.length === 0) return;
  const settings = await loadSettings(session.address);
  const built = await buildCalendarMessage({ email: session.address, name: settings.displayName }, mail);
  await sendMessage(session, built);
  // Sent; failing to file the copy must not report the message as unsent.
  await imap(async (client) => {
    const sent = await folderForRole(client, "sent");
    await appendMessage(client, sent, built.stored, ["\\Seen"], built.messageId);
  }).catch(() => {});
}

/** "Thursday 11 December 2026, 09:00 to 10:00 (Europe/Berlin)" */
export function formatWhen(t: { allDay: boolean; start: string; end: string }, zone: string): string {
  if (t.allDay) {
    const day = (d: string) => new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
    return t.start === t.end ? `${day(t.start)} (all day)` : `${day(t.start)} to ${day(t.end)} (all day)`;
  }
  const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: zone });
  const time = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: zone });
  const s = new Date(t.start);
  const e = new Date(t.end);
  const sameDay = date.format(s) === date.format(e);
  return sameDay
    ? `${date.format(s)}, ${time.format(s)} to ${time.format(e)} (${zone})`
    : `${date.format(s)}, ${time.format(s)} to ${date.format(e)}, ${time.format(e)} (${zone})`;
}

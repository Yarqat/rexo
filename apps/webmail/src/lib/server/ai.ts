import type { ImapFlow } from "imapflow";
import { AI_TEXT_LIMITS, clip, splitPlainText } from "@/lib/shared/ai-text";
import { formatAddress } from "@/lib/shared/format";
import { folderForRole, getMessage, listMessages, type RawMessage } from "./imap";
import { htmlToText } from "./sanitize";

/**
 * AI drafting: reads the mail a draft needs from the person's own mailbox,
 * with their own IMAP session. Mail content leaves webmail only for the API,
 * which passes it to the provider the administrator chose.
 */

function bodyText(raw: RawMessage): string {
  return (raw.text || (raw.rawHtml ? htmlToText(raw.rawHtml) : "")).replace(/\r\n?/g, "\n").trim();
}

/** The message being answered, as plain text, shortened to what the API accepts. */
export async function originalForDraft(client: ImapFlow, folder: string, uid: number): Promise<{ from: string; subject: string; text: string }> {
  const raw = await getMessage(client, folder, uid);
  const sender = raw.summary.from[0];
  return {
    from: clip(sender ? formatAddress(sender) : "", AI_TEXT_LIMITS.from),
    subject: clip(raw.summary.subject, AI_TEXT_LIMITS.subject),
    text: clip(bodyText(raw), 12_000),
  };
}

/**
 * The person's own most recent sent emails, only the part they wrote
 * (without quotes or signature). Used only when the administrator allows it
 * for the domain, and never stored.
 */
export async function recentSentTexts(client: ImapFlow, count: number): Promise<string[]> {
  if (count <= 0) return [];
  const sent = await folderForRole(client, "sent");
  // A few extra, because forwards and attachment-only mails have no writing of their own.
  const list = await listMessages(client, sent, 1, Math.min(count + 5, 30));
  const texts: string[] = [];
  for (const item of list.items) {
    if (texts.length >= count) break;
    const raw = await getMessage(client, sent, item.uid);
    const own = splitPlainText(bodyText(raw)).own;
    if (own.length >= 20) texts.push(clip(own, 1500));
  }
  return texts;
}

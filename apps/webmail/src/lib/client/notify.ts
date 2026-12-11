/**
 * In-tab notifications for new mail: who counts, and when to stay quiet.
 * Uses the browser's Notification API only while the page is open.
 */
import type { MessageSummary } from "@/lib/shared/types";

export type NotifyMode = "all" | "vips" | "off";

export interface NotifyPrefs {
  mode: NotifyMode;
  /** Addresses (or `@domain`) whose mail always counts as important. */
  vips: string[];
  /** "22:00" to "07:30"; equal or empty means no quiet hours. */
  quietStart: string;
  quietEnd: string;
}

export const DEFAULT_NOTIFY: NotifyPrefs = { mode: "off", vips: [], quietStart: "", quietEnd: "" };

function minutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** True during quiet hours, including ones that run past midnight. */
export function inQuietHours(prefs: Pick<NotifyPrefs, "quietStart" | "quietEnd">, now = new Date()): boolean {
  const start = minutes(prefs.quietStart);
  const end = minutes(prefs.quietEnd);
  if (start === null || end === null || start === end) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return start < end ? t >= start && t < end : t >= start || t < end;
}

export function isVip(address: string, vips: string[]): boolean {
  const a = address.toLowerCase();
  return vips.some((v) => {
    const x = v.trim().toLowerCase();
    return x.startsWith("@") ? a.endsWith(x) : x === a;
  });
}

/** Which of these new messages should raise a notification right now. */
export function messagesToNotify(messages: MessageSummary[], prefs: NotifyPrefs, now = new Date()): MessageSummary[] {
  if (prefs.mode === "off" || inQuietHours(prefs, now)) return [];
  const unread = messages.filter((m) => !m.flags.seen && !m.isNewsletter);
  if (prefs.mode === "all") return unread;
  return unread.filter((m) => m.flags.flagged || m.from.some((a) => isVip(a.address, prefs.vips)));
}

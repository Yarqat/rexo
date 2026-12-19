/**
 * Content checks run before a campaign is sent. Pure; the API's pre-send
 * check (sending/presend.service.ts) adds the checks that need the network
 * or the database.
 */

/** Gmail shows "[Message clipped]" and hides the rest, including the unsubscribe link, past about 102 KB of HTML. */
export const GMAIL_CLIP_BYTES = 102 * 1024;
export const SUBJECT_LONG = 60;
export const SUBJECT_TOO_LONG = 100;

export type Level = 'pass' | 'info' | 'warn' | 'block';

export interface Finding {
  id: string;
  level: Level;
  title: string;
  detail: string;
}

/** Warnings about a subject line, in plain words. */
export function subjectFindings(subject: string, label = 'The subject'): Finding[] {
  const out: Finding[] = [];
  const s = subject.trim();
  if (!s) return out;
  const length = [...s].length;
  if (length > SUBJECT_TOO_LONG) {
    out.push({ id: 'subject_length', level: 'warn', title: `${label} is very long`, detail: `It has ${length} characters. Most inboxes show about the first 40 to 60; put what matters first.` });
  } else if (length > SUBJECT_LONG) {
    out.push({ id: 'subject_length', level: 'info', title: `${label} may be cut short`, detail: `It has ${length} characters. Phones often show only the first 40 or so.` });
  }
  const letters = s.replace(/\{\{[^}]*\}\}/g, '').replace(/[^\p{L}]/gu, '');
  const upper = letters.replace(/[^\p{Lu}]/gu, '').length;
  if (letters.length >= 8 && upper / letters.length > 0.7) {
    out.push({ id: 'subject_caps', level: 'warn', title: `${label} is mostly in capital letters`, detail: 'Spam filters and readers treat shouting as a warning sign. Use normal capitals.' });
  }
  if (/!{2,}/.test(s) || (s.match(/!/g)?.length ?? 0) > 2) {
    out.push({ id: 'subject_exclamation', level: 'warn', title: `${label} has several exclamation marks`, detail: 'One at most: more look like spam to filters and to people.' });
  }
  if (/[$€£]\s?\d|\bfree\b|100%|\bact now\b|\bwinner\b/i.test(s)) {
    out.push({ id: 'subject_spammy', level: 'info', title: `${label} uses words spam filters watch for`, detail: 'Words like "free", "winner" or prices in the subject are fine now and then, but add to a spam score.' });
  }
  return out;
}

/** Images in the HTML with no alt attribute at all (alt="" is a deliberate choice for decoration and is fine). */
export function imagesWithoutAlt(html: string): number {
  let n = 0;
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    if (/\balt\s*=/i.test(tag)) continue;
    // The 1x1 open-estimate image is added later and has alt="".
    if (/\bwidth\s*=\s*["']?1["'\s>]/i.test(tag) && /\bheight\s*=\s*["']?1["'\s>]/i.test(tag)) continue;
    n += 1;
  }
  return n;
}

export function byteSize(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

/** "84 KB" */
export function kb(bytes: number): string {
  return `${Math.round(bytes / 1024)} KB`;
}

/** True when the text version says much less than the HTML, as with a message made of one big picture. */
export function textLooksEmpty(text: string, html: string): boolean {
  const words = (value: string): number => value.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
  const htmlWords = words(html.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '));
  return words(text) < 10 && htmlWords < 10;
}

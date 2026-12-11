/**
 * Recipient addresses for campaigns. Postfix runs with SMTPUTF8 off, so only
 * plain ASCII addresses can be sent to; anything else is refused when it is
 * added rather than failing later during a send.
 */

const LOCAL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Lowercased address, or null when it cannot be sent to. */
export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !LOCAL_RE.test(local)) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((l) => !LABEL_RE.test(l))) return null;
  const tld = labels[labels.length - 1] ?? '';
  if (!/^(xn--[a-z0-9-]+|[a-z]{2,63})$/.test(tld)) return null;
  return email;
}

export type MailboxProvider = 'gmail' | 'outlook' | 'yahoo' | 'other';
export const PROVIDERS: readonly MailboxProvider[] = ['gmail', 'outlook', 'yahoo', 'other'];

const GMAIL = new Set(['gmail.com', 'googlemail.com']);
const OUTLOOK_RE = /^(outlook|hotmail|live|msn|windowslive|passport)\.[a-z.]+$/;
// AOL and Verizon mail are run by Yahoo and share its limits.
const YAHOO_RE = /^((yahoo|ymail|rocketmail|aol|aim)\.[a-z.]+|verizon\.net)$/;

/**
 * The big consumer mailbox providers each throttle senders separately, so
 * the engine paces them separately. Decided from the address's domain;
 * businesses hosted at those providers under their own domain count as "other".
 */
export function providerOf(email: string): MailboxProvider {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  if (GMAIL.has(domain)) return 'gmail';
  if (OUTLOOK_RE.test(domain)) return 'outlook';
  if (YAHOO_RE.test(domain)) return 'yahoo';
  return 'other';
}

export function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1);
}

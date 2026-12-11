import { createHmac, randomUUID } from 'node:crypto';
import { safeEqual } from '../common/crypto';

/** Pure helpers for held mail: the Rspamd header, signed links and the daily summary text. */

/** `score=17.20; org=<uuid>` from the X-Rexo-Quarantine header Rspamd adds (rspamd.local.lua). */
export function parseQuarantineHeader(value: string | null): { score: number | null; organizationId: string } | null {
  if (!value) return null;
  const org = /(?:^|;)\s*org=([0-9a-f-]{36})\s*(?:;|$)/i.exec(value)?.[1];
  if (!org) return null;
  const scoreText = /(?:^|;)\s*score=(-?\d{1,4}(?:\.\d{1,4})?)\s*(?:;|$)/i.exec(value)?.[1];
  return { score: scoreText === undefined ? null : Number(scoreText), organizationId: org.toLowerCase() };
}

const ADDRESS_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export function isPlainAddress(value: string): boolean {
  return value.length <= 254 && ADDRESS_RE.test(value);
}

export function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

// --- Signed links -------------------------------------------------------------------

export interface LinkClaims {
  /** quarantine_messages.id */
  m: string;
  /** The recipient the link was made for. */
  r: string;
  /** Expiry, seconds since the epoch. */
  e: number;
}

function signature(secret: Buffer, payload: string): string {
  return createHmac('sha256', secret).update(`rexo:quarantine-link:${payload}`).digest('base64url');
}

export function signLink(secret: Buffer, claims: LinkClaims): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${payload}.${signature(secret, payload)}`;
}

/** The claims of a valid, unexpired link, or null. */
export function verifyLink(secret: Buffer, token: string, now = Date.now()): LinkClaims | null {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [payload = '', sig = '', extra] = token.split('.');
  if (!payload || !sig || extra !== undefined) return null;
  if (!safeEqual(sig, signature(secret, payload))) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const c = claims as Partial<LinkClaims>;
  if (typeof c.m !== 'string' || typeof c.r !== 'string' || typeof c.e !== 'number') return null;
  if (c.e * 1000 < now) return null;
  return { m: c.m, r: c.r, e: c.e };
}

// --- Daily summary ------------------------------------------------------------------

export interface DigestItem {
  receivedAt: Date;
  sender: string;
  subject: string;
  link: string | null;
}

function oneLine(value: string, max: number): string {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The whole summary message (headers and plain-text body), ready for sendmail. */
export function digestMessage(input: {
  from: string;
  to: string;
  hostname: string;
  retentionDays: number;
  canRelease: boolean;
  items: DigestItem[];
  now?: Date;
}): string {
  const now = input.now ?? new Date();
  const count = input.items.length;
  const lines: string[] = [
    `${count === 1 ? 'One message that looked like spam was' : `${count} messages that looked like spam were`} held for you instead of being delivered.`,
    '',
  ];
  for (const item of input.items) {
    lines.push(`- ${item.receivedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    lines.push(`  From:    ${oneLine(item.sender || '(no sender)', 200)}`);
    lines.push(`  Subject: ${oneLine(item.subject || '(no subject)', 200)}`);
    if (item.link) lines.push(`  Review:  ${item.link}`);
    lines.push('');
  }
  lines.push(
    input.canRelease
      ? 'If one of these is mail you want, open its review link to deliver it to your inbox.'
      : 'If one of these is mail you want, ask your mail administrator to deliver it.',
    `Held mail is deleted after ${input.retentionDays} day${input.retentionDays === 1 ? '' : 's'}.`,
    '',
    'This summary was sent by your mail server. You do not need to reply.',
  );
  const subject = count === 1 ? 'One message is waiting for review' : `${count} messages are waiting for review`;
  return [
    `From: Mail server <${input.from}>`,
    `To: <${input.to}>`,
    `Subject: ${subject}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomUUID()}@${input.hostname}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    'Auto-Submitted: auto-generated',
    '',
    lines.join('\n'),
    '',
  ].join('\n');
}

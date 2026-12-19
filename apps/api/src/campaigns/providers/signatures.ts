import { createHmac, createPublicKey, timingSafeEqual, verify as verifySignature, X509Certificate } from 'node:crypto';
import { safeEqual } from '../../common/crypto';

/**
 * Checks that a provider's webhook request really comes from the provider.
 * Pure functions: the caller passes the raw body, the headers and the stored
 * keys, and gets back ok or the reason it was refused. Reasons are shown on
 * the settings page, so they never contain a secret.
 */

export type Verdict = { ok: true } | { ok: false; reason: string };

const OK: Verdict = { ok: true };
const refuse = (reason: string): Verdict => ({ ok: false, reason });

function equalHex(given: string, expected: string): boolean {
  const a = Buffer.from(given.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Seconds between now and a Unix timestamp, or null when it is not one. */
function ageSeconds(timestamp: unknown, now: number): number | null {
  const n = typeof timestamp === 'string' && /^\d{1,12}$/.test(timestamp) ? Number(timestamp) : typeof timestamp === 'number' ? timestamp : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.abs(now / 1000 - n);
}

// --- Mailgun --------------------------------------------------------------------

/** How old a Mailgun signature may be. Mailgun retries for about 8 hours. */
export const MAILGUN_MAX_AGE_SECONDS = 24 * 3600;

/**
 * Mailgun: HMAC-SHA256 over timestamp + token with the account's webhook
 * signing key, hex. The JSON body carries { signature: { timestamp, token,
 * signature }, "event-data": {...} }.
 * https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/securing-webhooks
 */
export function verifyMailgun(body: unknown, signingKey: string, now = Date.now()): Verdict {
  const sig = (body as { signature?: { timestamp?: unknown; token?: unknown; signature?: unknown } } | null)?.signature;
  if (!sig || typeof sig.token !== 'string' || typeof sig.signature !== 'string' || (typeof sig.timestamp !== 'string' && typeof sig.timestamp !== 'number')) {
    return refuse('The request had no Mailgun signature.');
  }
  const age = ageSeconds(sig.timestamp, now);
  if (age === null) return refuse('The Mailgun signature had no valid timestamp.');
  const expected = createHmac('sha256', signingKey).update(`${sig.timestamp}${sig.token}`).digest('hex');
  if (!equalHex(sig.signature, expected)) return refuse('The Mailgun signature did not match. Check the webhook signing key.');
  if (age > MAILGUN_MAX_AGE_SECONDS) return refuse('The Mailgun signature is more than a day old.');
  return OK;
}

// --- SendGrid -------------------------------------------------------------------

/**
 * SendGrid Event Webhook: ECDSA (P-256) with SHA-256 over the timestamp
 * header followed by the raw body; the signature header is base64 DER and
 * the key from the settings is base64 DER (SPKI).
 * https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook-security-features
 */
export function verifySendgrid(raw: Buffer, headers: Record<string, string | undefined>, publicKey: string): Verdict {
  const signature = headers['x-twilio-email-event-webhook-signature'];
  const timestamp = headers['x-twilio-email-event-webhook-timestamp'];
  if (!signature || !timestamp) return refuse('The request had no SendGrid signature. Turn on the signed Event Webhook in SendGrid.');
  let key;
  try {
    key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  } catch {
    return refuse('The saved SendGrid verification key could not be read. Paste it again.');
  }
  let valid: boolean;
  try {
    valid = verifySignature('sha256', Buffer.concat([Buffer.from(timestamp, 'utf8'), raw]), { key, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'));
  } catch {
    valid = false;
  }
  return valid ? OK : refuse('The SendGrid signature did not match. Check the verification key.');
}

/** True for a base64 DER public key Node can read (the SendGrid verification key). */
export function readablePublicKey(value: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ec';
  } catch {
    return false;
  }
}

// --- HMAC of the raw body (MailerSend) ---------------------------------------------

/**
 * MailerSend: the "Signature" header is HMAC-SHA256 of the raw body with the
 * webhook's signing secret, hex.
 * https://developers.mailersend.com/api/v1/webhooks.html#security
 */
export function verifyBodyHmac(raw: Buffer, given: string | undefined, secret: string, provider: string): Verdict {
  if (!given) return refuse(`The request had no ${provider} signature.`);
  const expected = createHmac('sha256', secret).update(raw).digest('hex');
  return equalHex(given, expected) ? OK : refuse(`The ${provider} signature did not match. Check the signing secret.`);
}

// --- Basic auth ------------------------------------------------------------------------

/** The user name in the events URL for providers that use basic auth. */
export const WEBHOOK_USER = 'rexo';

export function verifyBasicAuth(header: string | undefined, password: string): Verdict {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header ?? '');
  if (!match) return refuse('The request had no user name and password. Paste the full events URL, with the user name and password in it.');
  const decoded = Buffer.from(match[1] as string, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  const user = colon === -1 ? decoded : decoded.slice(0, colon);
  const pass = colon === -1 ? '' : decoded.slice(colon + 1);
  // Both compared, always, so the time taken says nothing about which was wrong.
  const userOk = safeEqual(user, WEBHOOK_USER);
  const passOk = safeEqual(pass, password);
  return userOk && passOk ? OK : refuse('The user name or password in the request was wrong. Paste the events URL again.');
}

/**
 * Basic auth, or the password alone in the X-Rexo-Webhook-Secret header
 * (for providers that send custom headers rather than credentials in the
 * URL). With `optional`, a request with neither passes on its token alone;
 * one that brings credentials must bring the right ones.
 */
export function verifyWebhookPassword(authorization: string | undefined, secretHeader: string | undefined, password: string, optional = false): Verdict {
  if (secretHeader !== undefined && secretHeader !== '') {
    return safeEqual(secretHeader, password) ? OK : refuse('The X-Rexo-Webhook-Secret header was wrong. Copy the password again.');
  }
  if (!authorization) return optional ? OK : verifyBasicAuth(undefined, password);
  return verifyBasicAuth(authorization, password);
}

// --- Amazon SNS (Amazon SES notifications) ------------------------------------------------

export interface SnsMessage {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Subject?: string | null;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  SubscribeURL?: string;
  UnsubscribeURL?: string;
  Token?: string;
}

/** SNS hosts are sns.<region>.amazonaws.com (or .amazonaws.com.cn). The same rule the AWS SDK's validator uses. */
const SNS_HOST = /^sns\.[a-z0-9-]{3,}\.amazonaws\.com(\.cn)?$/;

/** True for an https URL on an Amazon SNS host, with no user, password or port. */
export function isSnsUrl(value: unknown, pemOnly = false): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  if (!SNS_HOST.test(url.hostname)) return false;
  return !pemOnly || /\.pem$/.test(url.pathname);
}

export function asSnsMessage(body: unknown): SnsMessage | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const text = (k: string) => typeof b[k] === 'string';
  if (!text('Type') || !text('MessageId') || !text('TopicArn') || !text('Message') || !text('Timestamp') || !text('Signature') || !text('SigningCertURL')) return null;
  if (typeof b.SignatureVersion !== 'string') return null;
  return b as unknown as SnsMessage;
}

/**
 * The text SNS signs: name, newline, value, newline, for a fixed list of
 * fields in byte order. Subject only when the message has one.
 * https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 */
export function snsStringToSign(msg: SnsMessage): string | null {
  let fields: string[];
  if (msg.Type === 'Notification') fields = ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'];
  else if (msg.Type === 'SubscriptionConfirmation' || msg.Type === 'UnsubscribeConfirmation') fields = ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  else return null;
  let out = '';
  for (const field of fields) {
    const value = (msg as unknown as Record<string, unknown>)[field];
    if (field === 'Subject' && (value === undefined || value === null)) continue;
    if (typeof value !== 'string') return null;
    out += `${field}\n${value}\n`;
  }
  return out;
}

/** Fetches a PEM certificate. Injected so tests never reach the network. */
export type CertFetcher = (url: string) => Promise<string>;

/**
 * Verifies an SNS message: the certificate must come from an SNS host over
 * https, be in date and be issued for an amazonaws.com name, and its key must
 * verify the signature (SHA1 for version 1, SHA256 for version 2).
 */
export async function verifySns(msg: SnsMessage, fetchCert: CertFetcher, now = new Date()): Promise<Verdict> {
  if (msg.SignatureVersion !== '1' && msg.SignatureVersion !== '2') return refuse('The SNS message has an unknown signature version.');
  if (!isSnsUrl(msg.SigningCertURL, true)) return refuse('The SNS signing certificate is not on an Amazon SNS address.');
  const text = snsStringToSign(msg);
  if (text === null) return refuse('The SNS message is missing fields that are signed.');
  let pem: string;
  try {
    pem = await fetchCert(msg.SigningCertURL);
  } catch {
    return refuse('The SNS signing certificate could not be fetched.');
  }
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(pem);
  } catch {
    return refuse('The SNS signing certificate could not be read.');
  }
  if (now < new Date(cert.validFrom) || now > new Date(cert.validTo)) return refuse('The SNS signing certificate is out of date.');
  const names = `${cert.subject}\n${cert.subjectAltName ?? ''}`.toLowerCase();
  if (!/amazonaws\.com/.test(names)) return refuse('The SNS signing certificate is not issued to Amazon.');
  let valid: boolean;
  try {
    valid = verifySignature(msg.SignatureVersion === '1' ? 'sha1' : 'sha256', Buffer.from(text, 'utf8'), cert.publicKey, Buffer.from(msg.Signature, 'base64'));
  } catch {
    valid = false;
  }
  return valid ? OK : refuse('The SNS signature did not match.');
}

/** The real certificate fetcher: https only, SNS hosts only, small answers, a short timeout, a small cache. */
export function snsCertFetcher(timeoutMs = 5000): CertFetcher {
  const cache = new Map<string, { pem: string; at: number }>();
  return async (url: string) => {
    if (!isSnsUrl(url, true)) throw new Error('not an SNS certificate URL');
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < 3600_000) return hit.pem;
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const pem = await response.text();
    if (pem.length > 16_384 || !pem.includes('BEGIN CERTIFICATE')) throw new Error('not a certificate');
    if (cache.size > 20) cache.clear();
    cache.set(url, { pem, at: Date.now() });
    return pem;
  };
}

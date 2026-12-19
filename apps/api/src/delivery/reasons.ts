/**
 * Turns what a receiving mail server (or Postfix itself) said into one plain
 * sentence a person can act on. The original words are always kept next to
 * it; this is only the headline.
 */

export type DeliveryStatus = 'sent' | 'deferred' | 'bounced' | 'expired';

interface Rule {
  test: RegExp;
  /** Matched against the DSN code (e.g. 5.1.1) when given, otherwise the text. */
  on: 'dsn' | 'text';
  reason: string;
}

// Order matters: the first match wins, so specific texts come before codes.
const RULES: Rule[] = [
  { on: 'text', test: /host or domain name not found|name service error|no mx|domain not found|nxdomain/i, reason: 'The recipient’s domain does not exist or has no mail server. Check the address for a typo.' },
  { on: 'text', test: /connection timed out|connect to .* (timed out|connection refused)|no route to host|network is unreachable|lost connection/i, reason: 'Their mail server could not be reached.' },
  { on: 'text', test: /greylist|try again later|please retry|temporarily deferred|4\.7\.1.*later/i, reason: 'Their mail server asked us to try again later. This is common for a first message and usually clears up on its own.' },
  { on: 'text', test: /user unknown|no such user|unknown user|does not exist|recipient address rejected|mailbox unavailable|invalid recipient|address rejected|unknown recipient|not found/i, reason: 'The address does not exist at the recipient’s provider. Check it for a typo.' },
  { on: 'text', test: /quota|mailbox (is )?full|over quota|insufficient storage|exceeded storage/i, reason: 'The recipient’s mailbox is full.' },
  { on: 'text', test: /too (large|big)|size limit|message size|exceeds.*size/i, reason: 'The message is too large for their mail server. Send smaller attachments or a link instead.' },
  { on: 'text', test: /spamhaus|blocklist|blacklist|block ?list|listed (at|on|in)|\brbl\b|\bdnsbl\b|reputation|banned/i, reason: 'Their mail server refused mail from this server’s address because it appears on a blocklist or has a poor reputation.' },
  { on: 'text', test: /\bspf\b|\bdkim\b|\bdmarc\b|unauthenticated|not authenticated|authentication (failed|required)/i, reason: 'Their mail server could not confirm the message really came from your domain. Check the domain’s DNS records (SPF, DKIM, DMARC).' },
  { on: 'text', test: /spam|unsolicited|content rejected|policy|rejected for policy|blocked/i, reason: 'Their mail server refused the message as possible spam or because of its own rules.' },
  { on: 'text', test: /\brate.?limit|too many (connections|messages|recipients)|throttl|exceeded.*(connections|messages)/i, reason: 'Their mail server is limiting how much mail it takes from this server. Rexo will keep trying.' },
  { on: 'text', test: /\btls\b|starttls|certificate|handshake/i, reason: 'A secure connection to their mail server could not be set up.' },
  { on: 'text', test: /returned to sender|expired/i, reason: 'Rexo kept trying for days and then gave up. The sender was sent a notice.' },
  { on: 'dsn', test: /^5\.1\.[0-3]$/, reason: 'The address does not exist at the recipient’s provider. Check it for a typo.' },
  { on: 'dsn', test: /^5\.1\./, reason: 'The recipient’s address was refused.' },
  { on: 'dsn', test: /^[45]\.2\.2$/, reason: 'The recipient’s mailbox is full.' },
  { on: 'dsn', test: /^5\.2\.1$/, reason: 'The recipient’s mailbox is switched off.' },
  { on: 'dsn', test: /^[45]\.[23]\.[34]$/, reason: 'The message is too large for their mail server.' },
  { on: 'dsn', test: /^[45]\.4\./, reason: 'Their mail server could not be reached.' },
  { on: 'dsn', test: /^[45]\.7\./, reason: 'Their mail server refused the message because of its rules or security checks.' },
];

/** One sentence explaining a result, or null when it needs none (a plain success). */
export function explain(status: DeliveryStatus, dsn: string | null, detail: string, relay: string | null): string {
  if (status === 'sent') {
    return isLocalRelay(relay) ? 'Delivered to the mailbox on this server.' : 'Accepted by the recipient’s mail server.';
  }
  const text = detail ?? '';
  for (const rule of RULES) {
    const subject = rule.on === 'dsn' ? (dsn ?? '') : text;
    if (subject && rule.test.test(subject)) return rule.reason;
  }
  if (status === 'expired') return 'Rexo kept trying for days and then gave up. The sender was sent a notice.';
  if (status === 'deferred') return 'Delivery is delayed. Rexo will keep trying automatically.';
  return 'Their mail server refused the message.';
}

/** Rexo hands local mail to Dovecot over LMTP; anything else is another server. */
export function isLocalRelay(relay: string | null): boolean {
  return !!relay && /^(dovecot(-core)?)\[/.test(relay);
}

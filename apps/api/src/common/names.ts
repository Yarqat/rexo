import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';

/**
 * Normalising and checking domain names, local parts and addresses.
 * Everything stored is lowercase ASCII; a Unicode domain is stored in its
 * punycode form so Postfix, Dovecot and DNS all see the same bytes.
 */

export type NameResult = { ok: true; value: string } | { ok: false; message: string };

const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// Names that can never be real, public mail domains.
const BLOCKED_SUFFIXES = ['localhost', 'local', 'localdomain', 'internal', 'invalid', 'test', 'onion', 'arpa', 'lan', 'home'];

export function normalizeDomainName(input: unknown): NameResult {
  if (typeof input !== 'string') return { ok: false, message: 'Enter a domain name such as example.org.' };
  let raw = input.trim().toLowerCase();
  if (raw.endsWith('.')) raw = raw.slice(0, -1);
  if (!raw) return { ok: false, message: 'Enter a domain name such as example.org.' };
  if (raw.length > 253 || /[\s/@:\\_*]/.test(raw)) {
    return { ok: false, message: 'A domain name can only contain letters, numbers, hyphens and dots.' };
  }
  if (isIP(raw) !== 0) return { ok: false, message: 'Enter a domain name, not an IP address.' };

  // domainToASCII returns '' when the name is not valid IDNA.
  const ascii = domainToASCII(raw);
  if (!ascii || ascii.length > 253) {
    return { ok: false, message: 'This is not a valid domain name.' };
  }
  const labels = ascii.split('.');
  if (labels.length < 2) {
    return { ok: false, message: 'Enter a full domain name with an ending, such as example.org.' };
  }
  for (const label of labels) {
    if (!LABEL_RE.test(label)) {
      return { ok: false, message: 'A domain name can only contain letters, numbers, hyphens and dots.' };
    }
  }
  const tld = labels[labels.length - 1] ?? '';
  if (/^\d+$/.test(tld)) return { ok: false, message: 'This is not a valid domain name.' };
  if (BLOCKED_SUFFIXES.includes(tld)) {
    return { ok: false, message: `Names ending in .${tld} cannot receive mail from the internet.` };
  }
  return { ok: true, value: ascii };
}

/** Local parts no one may claim: they belong to the mail system itself. */
export const RESERVED_LOCAL_PARTS = new Set([
  'mailer-daemon',
  'root',
  'nobody',
  'daemon',
  'bin',
  'sys',
  'www-data',
  'postfix',
  'dovecot',
  'rspamd',
  'clamav',
  'vmail',
  'double-bounce',
  // mail-ops: every domain's DMARC and TLS report addresses (postfix/rexo-mailops).
  'dmarc-reports',
  'tls-reports',
]);

/**
 * Role addresses every domain is expected to answer (RFC 2142). They may
 * exist as aliases that forward to a real person, but not as mailboxes with
 * their own password, which tend to be shared and forgotten.
 */
export const ROLE_LOCAL_PARTS = new Set(['postmaster', 'abuse', 'hostmaster', 'webmaster']);

const LOCAL_PART_RE = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;

export function normalizeLocalPart(input: unknown, kind: 'mailbox' | 'alias'): NameResult {
  if (typeof input !== 'string') return { ok: false, message: 'Enter the part of the address before the @.' };
  const value = input.trim().toLowerCase();
  if (!value) return { ok: false, message: 'Enter the part of the address before the @.' };
  if (value.length > 64) return { ok: false, message: 'The part before the @ can be at most 64 characters.' };
  if (!LOCAL_PART_RE.test(value) || value.includes('..')) {
    return {
      ok: false,
      message:
        'Use only letters, numbers, dots, hyphens and underscores, starting and ending with a letter or number.',
    };
  }
  if (RESERVED_LOCAL_PARTS.has(value)) {
    return { ok: false, message: `"${value}" is reserved for the mail system. Choose another name.` };
  }
  if (kind === 'mailbox' && ROLE_LOCAL_PARTS.has(value)) {
    return {
      ok: false,
      message: `"${value}" is a role address. Create it as an alias that forwards to a real mailbox instead.`,
    };
  }
  return { ok: true, value };
}

// Destinations may be outside this server, so plus-addressing and the wider
// set of characters other providers accept are allowed here.
const DEST_LOCAL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;

export function normalizeEmailAddress(input: unknown): NameResult {
  if (typeof input !== 'string') return { ok: false, message: 'Enter a full email address.' };
  const value = input.trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1 || value.length > 254) {
    return { ok: false, message: `"${value.slice(0, 80)}" is not a full email address.` };
  }
  const local = value.slice(0, at);
  if (local.length > 64 || !DEST_LOCAL_RE.test(local)) {
    return { ok: false, message: `"${value.slice(0, 80)}" is not a valid email address.` };
  }
  const domain = normalizeDomainName(value.slice(at + 1));
  if (!domain.ok) return { ok: false, message: `"${value.slice(0, 80)}" is not a valid email address.` };
  return { ok: true, value: `${local}@${domain.value}` };
}

export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'organization';
}

export const SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/;

import { createHash, randomBytes, randomInt } from 'node:crypto';

/**
 * Encrypted storage: the small, pure pieces of the key design. The migration
 * 20261219200100_encrypted_storage explains the whole design; in short:
 *
 *   K       a random mailbox secret (64 hex characters). Dovecot encrypts the
 *           mailbox's private key with it (crypt_user_key_password).
 *   wrap    K encrypted (pgp_sym_encrypt) with the SHA-256 hex of one
 *           credential: the mailbox password, an app password, or the
 *           recovery key. Dovecot computes that same value at sign-in as
 *           %{password | sha256} and unwraps K in its passdb query.
 */

/** pgcrypto options for every wrap: AES-256, iterated and salted SHA-256 (16 MiB per guess), no compression. */
export const WRAP_OPTIONS = 'cipher-algo=aes256, compress-algo=0, s2k-mode=3, s2k-digest-algo=sha256, s2k-count=16777216';

export const KEY_SECRET_RE = /^[0-9a-f]{64}$/;

/**
 * What Dovecot's `%{password | sha256}` gives for a password: SHA-256 of
 * its bytes, as lowercase hex (Dovecot hex-encodes a filter chain that ends
 * in binary output).
 */
export function credentialSecret(credential: string): string {
  return createHash('sha256').update(credential, 'utf8').digest('hex');
}

/** A new mailbox secret K. */
export function newKeySecret(): string {
  return randomBytes(32).toString('hex');
}

/** Lets the API tell a right K from a wrong one without storing K. */
export function keyCheck(key: string): string {
  return createHash('sha256').update(`rexo-mail-crypt-check:${key}`, 'utf8').digest('hex');
}

/**
 * Recovery keys use Crockford's base32 (no I, L, O or U), so a key copied by
 * hand cannot turn into another one: 24 characters in six groups, 120 bits.
 */
export const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECOVERY_LENGTH = 24;

export function newRecoveryKey(): string {
  let raw = '';
  for (let i = 0; i < RECOVERY_LENGTH; i += 1) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  return formatRecoveryKey(raw);
}

export function formatRecoveryKey(normalized: string): string {
  return normalized.match(/.{1,4}/g)?.join('-') ?? normalized;
}

/**
 * The 24 characters of a recovery key as typed or pasted: any case, with or
 * without dashes and spaces, and O, I and L read as 0, 1 and 1. Null when it
 * cannot be a recovery key.
 */
export function normalizeRecoveryKey(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (cleaned.length !== RECOVERY_LENGTH) return null;
  for (const ch of cleaned) if (!RECOVERY_ALPHABET.includes(ch)) return null;
  return cleaned;
}

/** The value a recovery key's wrap is keyed with (never a value Dovecot sees). */
export function recoverySecret(normalized: string): string {
  return credentialSecret(`rexo-recovery-key:${normalized}`);
}

/** Effective switch: the mailbox's own choice, else the organisation's; never for a shared mailbox. */
export function encryptionEnabled(input: { shared: boolean; choice: string | null | undefined; organizationOn: boolean }): boolean {
  if (input.shared) return false;
  if (input.choice === 'on') return true;
  if (input.choice === 'off') return false;
  return input.organizationOn;
}

export type EncryptionState = 'on' | 'waiting' | 'locked' | 'off';

/**
 * The one word shown for a mailbox:
 *   on       keys exist, the person's password opens them, new mail is encrypted
 *   waiting  switched on, keys are made at the person's next sign-in
 *   locked   keys exist but an administrator reset the password: only the
 *            recovery key opens the mail
 *   off      not switched on (mail stored earlier may still be encrypted: `keys`)
 */
export function encryptionState(input: { enabled: boolean; keys: boolean; locked: boolean }): EncryptionState {
  if (input.keys && input.locked) return 'locked';
  if (!input.enabled) return 'off';
  return input.keys ? 'on' : 'waiting';
}

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  credentialSecret,
  encryptionEnabled,
  encryptionState,
  formatRecoveryKey,
  keyCheck,
  newKeySecret,
  newRecoveryKey,
  normalizeRecoveryKey,
  RECOVERY_ALPHABET,
  recoverySecret,
  WRAP_OPTIONS,
} from '../../src/encryption/keys';

const DOVECOT = path.resolve(__dirname, '../../../../deployment/dovecot');

describe('encrypted storage keys', () => {
  it('derives the wrap secret exactly as Dovecot does with %{password | sha256}', () => {
    // Lowercase hex SHA-256 of the UTF-8 bytes, as Dovecot hex-encodes a binary filter result.
    expect(credentialSecret('correct horse')).toBe(createHash('sha256').update('correct horse').digest('hex'));
    expect(credentialSecret('pässwörd')).toBe(createHash('sha256').update(Buffer.from('pässwörd', 'utf8')).digest('hex'));
    expect(credentialSecret('x')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('makes key secrets Dovecot can take as a setting value', () => {
    const a = newKeySecret();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(newKeySecret()).not.toBe(a);
    expect(keyCheck(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(keyCheck(a)).not.toBe(credentialSecret(a));
  });

  it('makes recovery keys that survive being typed by hand', () => {
    const key = newRecoveryKey();
    expect(key).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
    const normalized = normalizeRecoveryKey(key)!;
    expect(normalized).toHaveLength(24);
    expect(formatRecoveryKey(normalized)).toBe(key);
    expect(normalizeRecoveryKey(` ${key.toLowerCase().replaceAll('-', ' ')} `)).toBe(normalized);
    expect(normalizeRecoveryKey('0O1I-L000-0000-0000-0000-0000')).toBe('001110000000000000000000');
    expect(normalizeRecoveryKey('too-short')).toBeNull();
    expect(normalizeRecoveryKey('UUUU-UUUU-UUUU-UUUU-UUUU-UUUU')).toBeNull();
    expect(RECOVERY_ALPHABET).toHaveLength(32);
    // The recovery wrap is never keyed with something Dovecot could be handed as a password.
    expect(recoverySecret(normalized)).not.toBe(credentialSecret(key));
    expect(recoverySecret(normalized)).not.toBe(credentialSecret(normalized));
  });

  it('follows the mailbox choice, then the organisation, and never encrypts a shared mailbox', () => {
    expect(encryptionEnabled({ shared: false, choice: null, organizationOn: true })).toBe(true);
    expect(encryptionEnabled({ shared: false, choice: null, organizationOn: false })).toBe(false);
    expect(encryptionEnabled({ shared: false, choice: 'on', organizationOn: false })).toBe(true);
    expect(encryptionEnabled({ shared: false, choice: 'off', organizationOn: true })).toBe(false);
    expect(encryptionEnabled({ shared: true, choice: 'on', organizationOn: true })).toBe(false);
  });

  it('names the state the admin panel shows', () => {
    expect(encryptionState({ enabled: false, keys: false, locked: false })).toBe('off');
    expect(encryptionState({ enabled: true, keys: false, locked: false })).toBe('waiting');
    expect(encryptionState({ enabled: true, keys: true, locked: false })).toBe('on');
    expect(encryptionState({ enabled: false, keys: true, locked: false })).toBe('off');
    expect(encryptionState({ enabled: true, keys: true, locked: true })).toBe('locked');
    expect(encryptionState({ enabled: false, keys: true, locked: true })).toBe('locked');
  });

  it('wraps with AES-256 and a slow, salted key derivation', () => {
    expect(WRAP_OPTIONS).toContain('cipher-algo=aes256');
    expect(WRAP_OPTIONS).toContain('s2k-mode=3');
    expect(WRAP_OPTIONS).toContain('s2k-digest-algo=sha256');
    expect(Number(/s2k-count=(\d+)/.exec(WRAP_OPTIONS)?.[1])).toBeGreaterThanOrEqual(4 * 1024 * 1024);
  });
});

describe('the Dovecot configuration for encrypted storage', () => {
  const conf = readFileSync(path.join(DOVECOT, 'dovecot.conf'), 'utf8');
  const crypt = readFileSync(path.join(DOVECOT, 'conf.d/35-encrypted-storage.conf'), 'utf8');
  const identity = readFileSync(path.join(DOVECOT, 'conf.d/40-identity.conf'), 'utf8');
  const settings = (text: string) =>
    text
      .split('\n')
      .map((l) => l.replace(/#.*$/, '').trim())
      .filter(Boolean);

  it('is included by dovecot.conf', () => {
    expect(conf).toContain('!include_try /etc/dovecot/conf.d/35-encrypted-storage.conf');
  });

  it('uses the Dovecot 2.4 setting names and keeps encryption off unless the userdb says otherwise', () => {
    const lines = settings(crypt);
    // The plugin default is aes-256-gcm-sha256; empty means "do not encrypt".
    expect(lines).toContain('crypt_write_algorithm =');
    expect(lines).toContain('crypt_user_key_curve = secp521r1');
    expect(lines).toContain('crypt_user_key_require_encrypted = yes');
    expect(lines).toContain('path = %{home}/Maildir/dovecot-attributes');
    // Never loaded for everyone, and never a key on disk or a 2.3 plugin {} block.
    expect(lines.join('\n')).not.toMatch(/mail_crypt\s*=\s*yes/);
    expect(lines.join('\n')).not.toMatch(/crypt_global|plugin\s*\{|mail_crypt_global|mail_crypt_save_version/);
    expect(lines.join('\n')).not.toMatch(/crypt_user_key_password/);
  });

  it('unwraps the key secret only in the sign-in queries, only for IMAP, from the hashed password', () => {
    for (const text of [conf, identity]) {
      expect(text).toContain("CASE WHEN '%{protocol}' = 'imap' THEN rexo_mail_crypt_unwrap(");
      expect(text).toContain("'%{password | sha256}')");
      expect(text).toContain('AS userdb_crypt_user_key_password');
      // The raw password never goes into a query.
      expect(text).not.toMatch(/%\{password\}/);
    }
  });

  it('sets the plugin and its settings per mailbox from the userdb query', () => {
    expect(conf).toContain(`AS "mail_plugins/mail_crypt"`);
    expect(conf).toContain('c.write_algorithm AS crypt_write_algorithm');
    expect(conf).toContain('AS mail_cache_min_mail_count');
    expect(conf).toContain('AS imap_fetch_failure');
    expect(conf).toContain('LEFT JOIN mail_crypt_users c ON c.email = m.email');
  });
});

import { Injectable } from '@nestjs/common';
import { Algorithm, hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { hash as bcryptHash, verify as bcryptVerify } from '@node-rs/bcrypt';
import { validationFailed } from '../common/errors';

export const PASSWORD_MIN_LENGTH = 10;
export const ADMIN_PASSWORD_MAX_LENGTH = 200;
/** bcrypt ignores everything after 72 bytes, so longer passwords are refused rather than silently cut. */
export const MAILBOX_PASSWORD_MAX_BYTES = 72;
export const MAILBOX_BCRYPT_COST = 12;

// OWASP's Argon2id baseline (19 MiB, 2 passes, 1 lane).
const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class PasswordsService {
  private dummyHash: Promise<string> | null = null;
  private dummyMailboxHash: Promise<string> | null = null;

  /** Throws a field error when the password is not acceptable. */
  checkPolicy(password: string, kind: 'admin' | 'mailbox', field = 'password'): void {
    if (password.length < PASSWORD_MIN_LENGTH) {
      throw validationFailed({ [field]: `Use at least ${PASSWORD_MIN_LENGTH} characters.` });
    }
    if (kind === 'mailbox' && Buffer.byteLength(password, 'utf8') > MAILBOX_PASSWORD_MAX_BYTES) {
      throw validationFailed({ [field]: 'Use a password of 72 characters or fewer.' });
    }
    if (kind === 'admin' && password.length > ADMIN_PASSWORD_MAX_LENGTH) {
      throw validationFailed({ [field]: `Use a password of ${ADMIN_PASSWORD_MAX_LENGTH} characters or fewer.` });
    }
    if (new Set(password).size < 4) {
      throw validationFailed({ [field]: 'This password is too easy to guess. Mix more characters.' });
    }
  }

  hashAdminPassword(password: string): Promise<string> {
    return argon2Hash(password, ARGON2_OPTIONS);
  }

  async verifyAdminPassword(encoded: string | null, password: string): Promise<boolean> {
    if (!encoded) {
      // Spend the same time as a real check so a missing account cannot be
      // told apart from a wrong password by timing.
      this.dummyHash ??= this.hashAdminPassword('rexo-dummy-password-for-timing');
      await argon2Verify(await this.dummyHash, password).catch(() => false);
      return false;
    }
    try {
      return await argon2Verify(encoded, password);
    } catch {
      return false;
    }
  }

  /**
   * Checks the password of an admin-panel account. An account linked to a
   * mailbox signs in with the mailbox's password (bcrypt), never an app
   * password; any other account with its own (Argon2id). Both checks always
   * run, one of them against a stand-in hash, so the time taken does not
   * tell what kind of account an address belongs to, or whether it exists.
   * Pass the account with `mailbox` loaded (or null when there is none).
   */
  async verifyAccountPassword(
    account: { passwordHash: string; mailboxId: string | null; mailbox?: { passwordHash: string } | null } | null,
    password: string,
  ): Promise<boolean> {
    const linked = account !== null && account.mailboxId !== null;
    const [adminOk, mailboxOk] = await Promise.all([
      this.verifyAdminPassword(account && !linked ? account.passwordHash : null, password),
      this.verifyMailboxHash(linked ? (account?.mailbox?.passwordHash ?? null) : null, password),
    ]);
    return linked ? mailboxOk : adminOk;
  }

  /** A mailbox password check; null spends the same time and answers false. */
  private async verifyMailboxHash(hashed: string | null, password: string): Promise<boolean> {
    // bcrypt only reads 72 bytes; a longer password is never a mailbox password.
    const tooLong = Buffer.byteLength(password, 'utf8') > MAILBOX_PASSWORD_MAX_BYTES;
    if (!hashed || tooLong) {
      this.dummyMailboxHash ??= this.hashMailboxPassword('rexo-dummy-password-for-timing');
      await bcryptVerify(password.slice(0, MAILBOX_PASSWORD_MAX_BYTES), await this.dummyMailboxHash).catch(() => false);
      return false;
    }
    try {
      return await bcryptVerify(password, hashed);
    } catch {
      return false;
    }
  }

  /** Bare `$2b$12$...` hash; the mail view adds Dovecot's `{BLF-CRYPT}` prefix. */
  async hashMailboxPassword(password: string): Promise<string> {
    return bcryptHash(password, { cost: MAILBOX_BCRYPT_COST, version: '2b', rejectLongPasswords: true });
  }

  verifyMailboxPassword(hashed: string, password: string): Promise<boolean> {
    return bcryptVerify(password, hashed);
  }
}

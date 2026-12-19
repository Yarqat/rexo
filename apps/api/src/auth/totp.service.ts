import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { authenticator } from 'otplib';
import { SecretBox, sha256 } from '../common/crypto';
import { type AppConfig, CONFIG } from '../config/config';
import { RedisService } from '../infra/redis.service';

const ISSUER = 'Rexo';
const RECOVERY_CODE_COUNT = 10;
// No 0/O/1/I/L, so a code read from paper cannot be mistyped into another valid one.
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** TOTP (RFC 6238, 6 digits, 30 seconds) through otplib; nothing home-made. */
@Injectable()
export class TotpService {
  private readonly box: SecretBox;
  private readonly totp = authenticator.clone({ window: 1, step: 30, digits: 6 });

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly redis: RedisService,
  ) {
    this.box = new SecretBox(config.secretKey);
  }

  newSecret(): string {
    return this.totp.generateSecret(20);
  }

  otpauthUrl(email: string, secret: string): string {
    return this.totp.keyuri(email, `${ISSUER} (${this.config.hostname})`, secret);
  }

  seal(secret: string): string {
    return this.box.seal('totp', secret);
  }

  open(sealed: string): string {
    return this.box.open('totp', sealed);
  }

  /**
   * Checks a 6-digit code. A code that has been accepted once for this
   * admin is refused for the rest of its lifetime, so one read over a
   * shoulder cannot be replayed.
   */
  async verify(adminId: string, sealedSecret: string, code: string): Promise<boolean> {
    const clean = code.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(clean)) return false;
    try {
      if (!this.totp.check(clean, this.open(sealedSecret))) return false;
    } catch {
      // A secret that cannot be decrypted or parsed can never match.
      return false;
    }
    const fresh = await this.redis.client.set(`totp:used:${adminId}:${clean}`, '1', 'EX', 120, 'NX');
    return fresh === 'OK';
  }

  newRecoveryCodes(): { codes: string[]; hashes: string[] } {
    const codes: string[] = [];
    for (let i = 0; i < RECOVERY_CODE_COUNT; i += 1) {
      const bytes = randomBytes(10);
      let raw = '';
      for (const b of bytes) raw += RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length];
      codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
    }
    return { codes, hashes: codes.map((c) => this.hashRecoveryCode(c)) };
  }

  hashRecoveryCode(code: string): string {
    return sha256(`recovery:${code.replace(/[\s-]+/g, '').toUpperCase()}`);
  }

  looksLikeRecoveryCode(code: string): boolean {
    return /^[A-Za-z0-9]{5}-?[A-Za-z0-9]{5}$/.test(code.trim());
  }
}

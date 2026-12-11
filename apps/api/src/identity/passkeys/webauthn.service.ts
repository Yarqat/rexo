import { Inject, Injectable } from '@nestjs/common';
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { WebauthnCredential } from '@prisma/client';
import { randomToken, sha256 } from '../../common/crypto';
import { ApiError, conflict, notFound, validationFailed } from '../../common/errors';
import { log } from '../../common/logger';
import { type AppConfig, CONFIG } from '../../config/config';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis.service';

/** Who a passkey belongs to: an administrator or a mailbox, never both. */
export type PasskeyOwner = { kind: 'admin'; id: string } | { kind: 'mailbox'; id: string };

export interface PasskeyDto {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  deviceType: string;
  backedUp: boolean;
}

/** A browser has five minutes to finish a ceremony. */
const CHALLENGE_SECONDS = 300;
export const PASSKEY_LIMIT = 10;
const RP_NAME = 'Rexo';

export const invalidPasskey = (): ApiError =>
  new ApiError(401, 'invalid_passkey', 'That passkey could not be confirmed. Try again, or use another way to sign in.');

export function toPasskeyDto(row: WebauthnCredential): PasskeyDto {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    deviceType: row.deviceType,
    backedUp: row.backedUp,
  };
}

function ownerWhere(owner: PasskeyOwner): { adminId: string } | { mailboxId: string } {
  return owner.kind === 'admin' ? { adminId: owner.id } : { mailboxId: owner.id };
}

/**
 * WebAuthn ceremonies through @simplewebauthn/server. The relying party is
 * the server's host name (REXO_HOSTNAME), so the admin panel and webmail,
 * both served from it, share it. Challenges live in Redis and are taken out
 * when used, so each one can be answered once.
 */
@Injectable()
export class WebauthnService {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  get rpId(): string {
    return this.config.hostname;
  }

  get origin(): string {
    return `https://${this.config.hostname}`;
  }

  private challengeKey(purpose: 'reg' | 'auth', owner: PasskeyOwner): string {
    return `webauthn:${purpose}:${owner.kind}:${owner.id}`;
  }

  private async takeChallenge(key: string): Promise<string | null> {
    return this.redis.client.getdel(key);
  }

  async list(owner: PasskeyOwner): Promise<PasskeyDto[]> {
    const rows = await this.prisma.webauthnCredential.findMany({ where: ownerWhere(owner), orderBy: { createdAt: 'asc' } });
    return rows.map(toPasskeyDto);
  }

  count(owner: PasskeyOwner): Promise<number> {
    return this.prisma.webauthnCredential.count({ where: ownerWhere(owner) });
  }

  async registrationOptions(owner: PasskeyOwner, userName: string, displayName: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const existing = await this.prisma.webauthnCredential.findMany({ where: ownerWhere(owner) });
    if (existing.length >= PASSKEY_LIMIT) {
      throw conflict('passkey_limit', `You can add up to ${PASSKEY_LIMIT} passkeys. Remove one you no longer use first.`);
    }
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: this.rpId,
      userName,
      userDisplayName: displayName,
      // A stable, opaque handle: the same person gets the same handle on every device.
      userID: new Uint8Array(Buffer.from(sha256(`${owner.kind}:${owner.id}`).slice(0, 32), 'hex')),
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.credentialId, transports: c.transports })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });
    await this.redis.client.set(this.challengeKey('reg', owner), options.challenge, 'EX', CHALLENGE_SECONDS);
    return options;
  }

  async register(owner: PasskeyOwner, rawName: string, response: unknown): Promise<PasskeyDto> {
    const name = rawName.trim();
    if (!name) throw validationFailed({ name: 'Give the passkey a name, such as "Laptop".' });
    const challenge = await this.takeChallenge(this.challengeKey('reg', owner));
    if (!challenge) {
      throw new ApiError(400, 'passkey_expired', 'Adding the passkey took too long. Start again.');
    }
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: response as RegistrationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        requireUserVerification: false,
      });
    } catch (err) {
      log('info', 'A passkey registration was refused.', { err });
      throw new ApiError(400, 'passkey_not_accepted', 'This passkey could not be added. Try again, or try another device.');
    }
    if (!verification.verified) {
      throw new ApiError(400, 'passkey_not_accepted', 'This passkey could not be added. Try again, or try another device.');
    }
    const info = verification.registrationInfo;
    if ((await this.count(owner)) >= PASSKEY_LIMIT) {
      throw conflict('passkey_limit', `You can add up to ${PASSKEY_LIMIT} passkeys. Remove one you no longer use first.`);
    }
    try {
      const row = await this.prisma.webauthnCredential.create({
        data: {
          ...ownerWhere(owner),
          credentialId: info.credential.id,
          publicKey: Buffer.from(info.credential.publicKey),
          counter: BigInt(info.credential.counter),
          transports: info.credential.transports ?? [],
          deviceType: info.credentialDeviceType,
          backedUp: info.credentialBackedUp,
          name: name.slice(0, 60),
        },
      });
      return toPasskeyDto(row);
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw conflict('passkey_exists', 'This passkey has already been added.');
      }
      throw err;
    }
  }

  async remove(owner: PasskeyOwner, id: string): Promise<PasskeyDto> {
    const row = await this.prisma.webauthnCredential.findFirst({ where: { id, ...ownerWhere(owner) } });
    if (!row) throw notFound('This passkey');
    await this.prisma.webauthnCredential.delete({ where: { id: row.id } });
    return toPasskeyDto(row);
  }

  /** Options for a second step: only this owner's passkeys are offered. */
  async authenticationOptions(owner: PasskeyOwner): Promise<PublicKeyCredentialRequestOptionsJSON | null> {
    const creds = await this.prisma.webauthnCredential.findMany({ where: ownerWhere(owner) });
    if (creds.length === 0) return null;
    const options = await generateAuthenticationOptions({
      rpID: this.rpId,
      allowCredentials: creds.map((c) => ({ id: c.credentialId, transports: c.transports })),
      userVerification: 'preferred',
    });
    await this.redis.client.set(this.challengeKey('auth', owner), options.challenge, 'EX', CHALLENGE_SECONDS);
    return options;
  }

  /** Checks a second-step answer from this owner. Never throws for a bad answer; returns false. */
  async verifyForOwner(owner: PasskeyOwner, response: unknown): Promise<boolean> {
    const challenge = await this.takeChallenge(this.challengeKey('auth', owner));
    if (!challenge) return false;
    const credentialId = (response as { id?: unknown } | null)?.id;
    if (typeof credentialId !== 'string') return false;
    const row = await this.prisma.webauthnCredential.findFirst({ where: { credentialId, ...ownerWhere(owner) } });
    if (!row) return false;
    return (await this.verifyAssertion(row, challenge, response, false)) !== null;
  }

  /**
   * Options for signing in with a passkey alone (administrators only): no
   * account is named, the browser offers the passkeys it has for this site,
   * and user verification (PIN or biometrics) is required, so the passkey
   * counts as both factors.
   */
  async discoverableOptions(): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
    const options = await generateAuthenticationOptions({ rpID: this.rpId, userVerification: 'required' });
    const challengeId = randomToken(24);
    await this.redis.client.set(`webauthn:auth:anon:${sha256(challengeId)}`, options.challenge, 'EX', CHALLENGE_SECONDS);
    return { challengeId, options };
  }

  /** Returns the administrator's credential row when the answer is valid, else null. */
  async verifyDiscoverable(challengeId: string, response: unknown): Promise<WebauthnCredential | null> {
    if (!challengeId || challengeId.length > 100) return null;
    const challenge = await this.takeChallenge(`webauthn:auth:anon:${sha256(challengeId)}`);
    if (!challenge) return null;
    const credentialId = (response as { id?: unknown } | null)?.id;
    if (typeof credentialId !== 'string') return null;
    const row = await this.prisma.webauthnCredential.findFirst({ where: { credentialId, adminId: { not: null } } });
    if (!row) return null;
    return this.verifyAssertion(row, challenge, response, true);
  }

  private async verifyAssertion(
    row: WebauthnCredential,
    challenge: string,
    response: unknown,
    requireUserVerification: boolean,
  ): Promise<WebauthnCredential | null> {
    try {
      const result = await verifyAuthenticationResponse({
        response: response as AuthenticationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        credential: {
          id: row.credentialId,
          publicKey: new Uint8Array(row.publicKey),
          counter: Number(row.counter),
          transports: row.transports,
        },
        requireUserVerification,
      });
      if (!result.verified) return null;
      // A counter that does not move forward is checked by the library
      // (cloned authenticator); store the new value with the time of use.
      const updated = await this.prisma.webauthnCredential.update({
        where: { id: row.id },
        data: {
          counter: BigInt(result.authenticationInfo.newCounter),
          backedUp: result.authenticationInfo.credentialBackedUp,
          lastUsedAt: new Date(),
        },
      });
      return updated;
    } catch (err) {
      log('info', 'A passkey answer was refused.', { err });
      return null;
    }
  }
}

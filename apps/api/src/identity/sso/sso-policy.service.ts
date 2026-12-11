import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { forbidden } from '../../common/errors';
import { PrismaService } from '../../infra/prisma.service';

export const SSO_SETTINGS_KEY = 'identity.sso';

export interface SsoSettings {
  /** While true, only single sign-on works, except for the break-glass accounts. */
  requireSso: boolean;
  /** Owners who may still sign in with a password (and passkey) when single sign-on is required. */
  breakGlassAdminIds: string[];
}

type Db = PrismaService | Prisma.TransactionClient;

/** Reads the server-wide single sign-on switch. Used by every local sign-in path. */
@Injectable()
export class SsoPolicyService {
  constructor(private readonly prisma: PrismaService) {}

  async settings(db: Db = this.prisma): Promise<SsoSettings> {
    const row = await db.setting.findUnique({ where: { key: SSO_SETTINGS_KEY } });
    const value = (row?.value ?? {}) as Partial<SsoSettings>;
    return {
      requireSso: value.requireSso === true,
      breakGlassAdminIds: Array.isArray(value.breakGlassAdminIds)
        ? value.breakGlassAdminIds.filter((v): v is string => typeof v === 'string')
        : [],
    };
  }

  async save(settings: SsoSettings, db: Db = this.prisma): Promise<void> {
    const value = settings as unknown as Prisma.InputJsonValue;
    await db.setting.upsert({ where: { key: SSO_SETTINGS_KEY }, create: { key: SSO_SETTINGS_KEY, value }, update: { value } });
  }

  /**
   * Throws 403 `sso_required` when single sign-on is required and this
   * account (null: unknown account) is not one of the break-glass owners.
   */
  async assertLocalSignInAllowed(adminId: string | null): Promise<void> {
    const s = await this.settings();
    if (!s.requireSso) return;
    if (adminId && s.breakGlassAdminIds.includes(adminId)) return;
    throw forbidden(
      'This server requires single sign-on. Use the single sign-on button on the sign-in page.',
      'sso_required',
    );
  }
}

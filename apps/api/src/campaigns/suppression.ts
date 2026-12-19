import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../infra/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

export type SuppressionReason = 'unsubscribed' | 'hard_bounce' | 'soft_bounce' | 'complaint' | 'manual';

// A stronger reason replaces a weaker one; a weaker one never hides a stronger one.
const STRENGTH: Record<SuppressionReason, number> = { manual: 1, soft_bounce: 2, hard_bounce: 3, unsubscribed: 4, complaint: 5 };

/** Reasons an administrator may lift. The others only lift when the person signs up again and confirms. */
export const REMOVABLE_REASONS: readonly SuppressionReason[] = ['manual', 'soft_bounce', 'hard_bounce'];

export async function suppress(db: Db, organizationId: string, email: string, reason: SuppressionReason, detail = ''): Promise<void> {
  const existing = await db.campaignSuppression.findUnique({ where: { organizationId_email: { organizationId, email } } });
  if (!existing) {
    await db.campaignSuppression
      .create({ data: { organizationId, email, reason, detail: detail.slice(0, 300) } })
      // Another report for the same address won the race; that row stands.
      .catch((err: unknown) => {
        if ((err as { code?: string }).code !== 'P2002') throw err;
      });
    return;
  }
  if ((STRENGTH[reason] ?? 0) > (STRENGTH[existing.reason as SuppressionReason] ?? 0)) {
    await db.campaignSuppression.update({ where: { id: existing.id }, data: { reason, detail: detail.slice(0, 300) } });
  }
}

export async function suppressionOf(db: Db, organizationId: string, email: string): Promise<{ reason: string } | null> {
  return db.campaignSuppression.findUnique({ where: { organizationId_email: { organizationId, email } }, select: { reason: true } });
}

export const SUPPRESSION_LABEL: Record<string, string> = {
  unsubscribed: 'unsubscribed',
  hard_bounce: 'the address does not exist',
  soft_bounce: 'repeated delivery failures',
  complaint: 'reported a message as spam',
  manual: 'added by an administrator',
};

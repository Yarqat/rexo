import { Get } from '@nestjs/common';
import { notFound } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import { UsageService } from '../mailboxes/usage.service';
import { InternalController, MailboxUser } from './decorators';
import type { MailboxActor } from './mailbox-actor';

export interface InternalMeDto extends MailboxActor {
  displayName: string;
  /** 0 means unlimited. */
  quotaMb: number;
  /** Null when Dovecot's figures are missing or out of date; never means empty. */
  usedMb: number | null;
  usageUpdatedAt: Date | null;
}

/** Who webmail is acting for. Also the simplest way for webmail to check the internal API works. */
@InternalController()
export class InternalMeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usage: UsageService,
  ) {}

  @Get('me')
  async me(@MailboxUser() mailbox: MailboxActor): Promise<InternalMeDto> {
    const [row, snapshot] = await Promise.all([
      this.prisma.mailbox.findUnique({
        where: { id: mailbox.mailboxId },
        select: { displayName: true, quotaMb: true },
      }),
      this.usage.snapshot(),
    ]);
    if (!row) throw notFound('This mailbox');
    return {
      ...mailbox,
      displayName: row.displayName,
      quotaMb: row.quotaMb,
      usedMb: this.usage.usedMb(snapshot, mailbox.address),
      usageUpdatedAt: snapshot.updatedAt,
    };
  }
}

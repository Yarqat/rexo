import { Injectable } from '@nestjs/common';
import { notFound } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import type { MailboxActor } from '../internal/mailbox-actor';
import { ModerationService } from './moderation.service';
import { rightsOf } from './rights';
import type { AccessibleMailboxDto, IdentityDto, ModerationQueueDto } from './sharing.dto';

@Injectable()
export class SharingInternalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly moderation: ModerationService,
  ) {}

  /**
   * The From addresses the signed-in mailbox may use, read from the same
   * view Postfix enforces (mail_sender_logins), so webmail can never offer
   * an address the mail server would refuse, nor miss one it would accept.
   */
  async identities(mailbox: MailboxActor): Promise<IdentityDto[]> {
    const rows = await this.prisma.$queryRaw<Array<{ sender: string }>>`
      SELECT "sender" FROM "mail_sender_logins" WHERE "login" = ${mailbox.address} ORDER BY "sender"`;
    const senders = rows.map((r) => r.sender);
    const [grants, mailboxes] = await Promise.all([
      this.prisma.mailboxGrant.findMany({
        where: { granteeId: mailbox.mailboxId, mailbox: { address: { in: senders } } },
        include: { mailbox: { select: { address: true } } },
      }),
      this.prisma.mailbox.findMany({ where: { address: { in: [...senders, mailbox.address] } }, select: { address: true, displayName: true } }),
    ]);
    const grantByAddress = new Map(grants.map((g) => [g.mailbox.address, g]));
    const names = new Map(mailboxes.map((m) => [m.address, m.displayName]));
    const own = names.get(mailbox.address) ?? '';

    const items: IdentityDto[] = [];
    // A mailbox whose sending is suspended has no rows at all; it still gets
    // its own address back, and Postfix will say why sending fails.
    items.push({ address: mailbox.address, displayName: own, kind: 'own' });
    for (const sender of senders) {
      if (sender === mailbox.address) continue;
      const grant = grantByAddress.get(sender);
      if (grant) {
        items.push({ address: sender, displayName: names.get(sender) ?? '', kind: grant.canSendAs ? 'send_as' : 'on_behalf' });
      } else {
        // An alias that delivers to this mailbox: sent under the person's own name.
        items.push({ address: sender, displayName: own, kind: 'alias' });
      }
    }
    return items;
  }

  /** Shared mailboxes and colleagues' mailboxes this person can open. */
  async accessible(mailbox: MailboxActor): Promise<AccessibleMailboxDto[]> {
    const rows = await this.prisma.$queryRaw<Array<{ owner: string }>>`
      SELECT "owner" FROM "mail_acl" WHERE "grantee" = ${mailbox.address}`;
    const owners = rows.map((r) => r.owner);
    if (owners.length === 0) return [];
    const grants = await this.prisma.mailboxGrant.findMany({
      where: { granteeId: mailbox.mailboxId, mailbox: { address: { in: owners } } },
      include: { mailbox: { select: { address: true, displayName: true, shared: true } } },
      orderBy: { mailbox: { address: 'asc' } },
    });
    return grants.map((g) => ({
      address: g.mailbox.address,
      displayName: g.mailbox.displayName,
      shared: g.mailbox.shared,
      rights: rightsOf(g),
    }));
  }

  private moderatedGroups(mailbox: MailboxActor) {
    return this.prisma.distributionGroup.findMany({
      where: { moderators: { some: { mailboxId: mailbox.mailboxId } }, domain: { organizationId: mailbox.organizationId } },
      select: { id: true, address: true, name: true, domainId: true },
      orderBy: { address: 'asc' },
    });
  }

  async moderationQueue(mailbox: MailboxActor): Promise<ModerationQueueDto> {
    const groups = await this.moderatedGroups(mailbox);
    const items = await this.moderation.heldFor(groups);
    return { groups: groups.map((g) => ({ id: g.id, address: g.address, name: g.name })), items };
  }

  /** A group this mailbox moderates, or 404. */
  async moderatedGroup(mailbox: MailboxActor, groupId: string): Promise<{ id: string; address: string; domainId: string; organizationId: string }> {
    const group = (await this.moderatedGroups(mailbox)).find((g) => g.id === groupId);
    if (!group) throw notFound('This group');
    return { ...group, organizationId: mailbox.organizationId };
  }
}

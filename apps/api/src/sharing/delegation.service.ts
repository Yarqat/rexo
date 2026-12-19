import { Injectable } from '@nestjs/common';
import type { AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { notFound } from '../common/errors';
import { EncryptionService } from '../encryption/encryption.service';
import { PrismaService } from '../infra/prisma.service';
import type { MailboxActor } from '../internal/mailbox-actor';
import { type ChangeBy, delegateDto, GrantsService } from './grants.service';
import type { MailboxInOrg } from './lookup';
import type { AddDelegateDto, DelegateDto, UpdateDelegateDto } from './sharing.dto';

/**
 * Delegation of a personal mailbox: its owner (in webmail) or an
 * administrator lets another mailbox in the same organisation read it and/or
 * send on its behalf. Stored as mailbox_grants rows that never carry the
 * write or send-as rights; those belong to shared mailboxes.
 */
@Injectable()
export class DelegationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly grants: GrantsService,
    private readonly encryption: EncryptionService,
  ) {}

  private async personal(where: object, notFoundWhat: string): Promise<MailboxInOrg> {
    const row = await this.prisma.mailbox.findFirst({
      where: { AND: [where, { shared: false }] },
      include: { domain: { select: { name: true, organizationId: true } } },
    });
    if (!row) throw notFound(notFoundWhat);
    return row;
  }

  ownerForAdmin(actor: Actor, mailboxId: string): Promise<MailboxInOrg> {
    return this.personal({ AND: [actor.mailboxWhere(), { id: mailboxId }] }, 'This mailbox');
  }

  ownerForMailbox(mailbox: MailboxActor): Promise<MailboxInOrg> {
    return this.personal({ id: mailbox.mailboxId }, 'This mailbox');
  }

  async list(owner: MailboxInOrg): Promise<DelegateDto[]> {
    return (await this.grants.list(owner.id)).map(delegateDto);
  }

  async add(owner: MailboxInOrg, dto: AddDelegateDto, by: ChangeBy, ctx: AuditContext): Promise<DelegateDto> {
    // encrypted-storage: the owner's mail is encrypted to the owner's key
    // only, so a delegate could never open it (the mail_acl view leaves such
    // mailboxes out as well).
    if (dto.read) await this.encryption.assertCanDelegate(owner.id);
    return delegateDto(
      await this.grants.add(owner, dto.address, { read: dto.read ?? false, sendOnBehalf: dto.sendOnBehalf ?? false }, by, ctx, 'delegate'),
    );
  }

  async update(owner: MailboxInOrg, delegateId: string, dto: UpdateDelegateDto, by: ChangeBy, ctx: AuditContext): Promise<DelegateDto> {
    if (dto.read) await this.encryption.assertCanDelegate(owner.id);
    return delegateDto(await this.grants.update(owner, delegateId, { read: dto.read, sendOnBehalf: dto.sendOnBehalf }, by, ctx, 'delegate'));
  }

  remove(owner: MailboxInOrg, delegateId: string, by: ChangeBy, ctx: AuditContext): Promise<void> {
    return this.grants.remove(owner, delegateId, by, ctx, 'delegate');
  }
}

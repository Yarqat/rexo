import { Injectable } from '@nestjs/common';
import type { Mailbox, MailboxGrant } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { conflict, notFound, validationFailed } from '../common/errors';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { findMailboxInOrg, type MailboxInOrg } from './lookup';
import { grantData, mergeRights, NO_RIGHTS, type RightsInput, rightsOf } from './rights';
import type { DelegateDto, MemberDto } from './sharing.dto';

/** Who is making a change: an administrator, or a mailbox user through webmail. */
export type ChangeBy = { actor: Actor } | { mailbox: string };

type GrantWithGrantee = MailboxGrant & { grantee: Mailbox };

export function memberDto(row: GrantWithGrantee): MemberDto {
  return {
    mailboxId: row.grantee.id,
    address: row.grantee.address,
    displayName: row.grantee.displayName,
    rights: rightsOf(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function delegateDto(row: GrantWithGrantee): DelegateDto {
  return {
    mailboxId: row.grantee.id,
    address: row.grantee.address,
    displayName: row.grantee.displayName,
    read: row.canRead,
    sendOnBehalf: row.canSendOnBehalf,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Rows in mailbox_grants: members of shared mailboxes and delegates of
 * personal ones. Postfix and Dovecot pick changes up from the mail views by
 * themselves (Dovecot's ACL sync runs every few seconds), so nothing here
 * has to talk to a mail service or restart one.
 */
@Injectable()
export class GrantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  list(ownerId: string): Promise<GrantWithGrantee[]> {
    return this.prisma.mailboxGrant.findMany({
      where: { mailboxId: ownerId },
      include: { grantee: true },
      orderBy: { grantee: { address: 'asc' } },
    });
  }

  private auditActor(by: ChangeBy): { actor?: Actor; actorLabel?: string } {
    return 'actor' in by ? { actor: by.actor } : { actorLabel: by.mailbox };
  }

  async add(
    owner: MailboxInOrg,
    granteeAddress: string,
    change: RightsInput,
    by: ChangeBy,
    ctx: AuditContext,
    kind: 'member' | 'delegate',
  ): Promise<GrantWithGrantee> {
    const field = 'address';
    const grantee = await findMailboxInOrg(this.prisma, granteeAddress, owner.domain.organizationId, {
      field,
      personalOnly: true,
      // An administrator may only hand out access to people they can see.
      scope: 'actor' in by ? by.actor.mailboxWhere() : undefined,
    });
    if (grantee.id === owner.id) {
      throw validationFailed({ [field]: kind === 'member' ? 'A mailbox cannot be its own member.' : 'You cannot delegate your mailbox to yourself.' });
    }
    const rights = mergeRights(NO_RIGHTS, change);
    const existing = await this.prisma.mailboxGrant.count({ where: { mailboxId: owner.id, granteeId: grantee.id } });
    if (existing > 0) {
      throw kind === 'member'
        ? conflict('already_member', `${grantee.address} is already a member of ${owner.address}. Change their rights instead.`, { [field]: 'Already a member.' })
        : conflict('already_delegate', `${grantee.address} already has access to ${owner.address}. Change their rights instead.`, { [field]: 'Already has access.' });
    }
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.mailboxGrant.create({
        data: { mailboxId: owner.id, granteeId: grantee.id, ...grantData(rights) },
        include: { grantee: true },
      });
      await this.audit.record(
        {
          action: kind === 'member' ? 'shared_mailbox.member_add' : 'delegation.grant',
          ...this.auditActor(by),
          targetType: 'mailbox',
          targetId: owner.id,
          target: owner.address,
          organizationId: owner.domain.organizationId,
          details: { grantee: grantee.address, rights },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        kind === 'member' ? 'shared_mailbox.member_added' : 'delegation.granted',
        { mailboxId: owner.id, address: owner.address, granteeId: grantee.id, grantee: grantee.address, rights },
        { organizationId: owner.domain.organizationId, domainId: owner.domainId },
        tx,
      );
      return row;
    });
  }

  private async find(owner: MailboxInOrg, granteeId: string, kind: 'member' | 'delegate'): Promise<GrantWithGrantee> {
    const row = await this.prisma.mailboxGrant.findFirst({
      where: { mailboxId: owner.id, granteeId },
      include: { grantee: true },
    });
    if (!row) throw notFound(kind === 'member' ? 'This member' : 'This delegate');
    return row;
  }

  async update(
    owner: MailboxInOrg,
    granteeId: string,
    change: RightsInput,
    by: ChangeBy,
    ctx: AuditContext,
    kind: 'member' | 'delegate',
  ): Promise<GrantWithGrantee> {
    const existing = await this.find(owner, granteeId, kind);
    const before = rightsOf(existing);
    const rights = mergeRights(before, change);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.mailboxGrant.update({
        where: { id: existing.id },
        data: grantData(rights),
        include: { grantee: true },
      });
      await this.audit.record(
        {
          action: kind === 'member' ? 'shared_mailbox.member_update' : 'delegation.update',
          ...this.auditActor(by),
          targetType: 'mailbox',
          targetId: owner.id,
          target: owner.address,
          organizationId: owner.domain.organizationId,
          details: { grantee: existing.grantee.address, before, rights },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        kind === 'member' ? 'shared_mailbox.member_updated' : 'delegation.updated',
        { mailboxId: owner.id, address: owner.address, granteeId: existing.granteeId, grantee: existing.grantee.address, rights },
        { organizationId: owner.domain.organizationId, domainId: owner.domainId },
        tx,
      );
      return row;
    });
  }

  async remove(owner: MailboxInOrg, granteeId: string, by: ChangeBy, ctx: AuditContext, kind: 'member' | 'delegate'): Promise<void> {
    const existing = await this.find(owner, granteeId, kind);
    await this.prisma.$transaction(async (tx) => {
      await tx.mailboxGrant.delete({ where: { id: existing.id } });
      await this.audit.record(
        {
          action: kind === 'member' ? 'shared_mailbox.member_remove' : 'delegation.revoke',
          ...this.auditActor(by),
          targetType: 'mailbox',
          targetId: owner.id,
          target: owner.address,
          organizationId: owner.domain.organizationId,
          details: { grantee: existing.grantee.address },
        },
        ctx,
        tx,
      );
      await this.events.emit(
        kind === 'member' ? 'shared_mailbox.member_removed' : 'delegation.revoked',
        { mailboxId: owner.id, address: owner.address, granteeId: existing.granteeId, grantee: existing.grantee.address },
        { organizationId: owner.domain.organizationId, domainId: owner.domainId },
        tx,
      );
    });
  }
}

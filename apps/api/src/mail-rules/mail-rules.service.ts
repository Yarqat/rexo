import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { forbidden, notFound } from '../common/errors';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import type { MailboxActor } from '../internal/mailbox-actor';
import type { InternalMailRulesDto, OrganizationMailSettingsDto, UpdateOrganizationMailSettingsDto } from './mail-rules.dto';

type Db = PrismaService | Prisma.TransactionClient;

/** Whether an organisation lets its aliases and filters forward mail to other servers. */
export async function forwardingAllowed(db: Db, organizationId: string): Promise<boolean> {
  const row = await db.organizationMailSettings.findUnique({
    where: { organizationId },
    select: { allowExternalForwarding: true },
  });
  return row?.allowExternalForwarding ?? false;
}

@Injectable()
export class MailRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  /**
   * Owners see every organisation, organisation administrators their own, and
   * domain administrators the organisations their domains belong to (so the
   * alias form can say whether forwarding is available). Anything else is
   * answered exactly like an id that does not exist.
   */
  private async visibleOrganization(actor: Actor, id: string): Promise<{ id: string; name: string }> {
    const where: Prisma.OrganizationWhereInput = actor.isOwner
      ? { id }
      : {
          id,
          OR: [
            { id: { in: actor.orgIds } },
            { domains: { some: { id: { in: actor.domainIds } } } },
          ],
        };
    const org = await this.prisma.organization.findFirst({ where, select: { id: true, name: true } });
    if (!org) throw notFound('This organisation');
    return org;
  }

  async get(actor: Actor, organizationId: string): Promise<OrganizationMailSettingsDto> {
    const org = await this.visibleOrganization(actor, organizationId);
    const row = await this.prisma.organizationMailSettings.findUnique({ where: { organizationId: org.id } });
    return {
      organizationId: org.id,
      allowExternalForwarding: row?.allowExternalForwarding ?? false,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async update(
    actor: Actor,
    organizationId: string,
    dto: UpdateOrganizationMailSettingsDto,
    ctx: AuditContext,
  ): Promise<OrganizationMailSettingsDto> {
    const org = await this.visibleOrganization(actor, organizationId);
    if (!actor.canManageOrganization(org.id)) {
      throw forbidden("Only the server owner or this organisation's administrators can change whether mail may be forwarded to other servers.");
    }
    const before = await forwardingAllowed(this.prisma, org.id);
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.organizationMailSettings.upsert({
        where: { organizationId: org.id },
        create: { organizationId: org.id, allowExternalForwarding: dto.allowExternalForwarding },
        update: { allowExternalForwarding: dto.allowExternalForwarding },
      });
      if (before !== dto.allowExternalForwarding) {
        await this.audit.record(
          {
            action: dto.allowExternalForwarding ? 'organization.forwarding_enable' : 'organization.forwarding_disable',
            actor,
            targetType: 'organization',
            targetId: org.id,
            target: org.name,
            organizationId: org.id,
            details: { allowExternalForwarding: dto.allowExternalForwarding },
          },
          ctx,
          tx,
        );
        await this.events.emit(
          dto.allowExternalForwarding ? 'organization.forwarding_enabled' : 'organization.forwarding_disabled',
          { organizationId: org.id, name: org.name },
          { organizationId: org.id },
          tx,
        );
      }
      return saved;
    });
    return { organizationId: org.id, allowExternalForwarding: row.allowExternalForwarding, updatedAt: row.updatedAt };
  }

  /** For webmail: the switch and the addresses that reach this mailbox. */
  async forMailbox(mailbox: MailboxActor): Promise<InternalMailRulesDto> {
    const [allow, aliases] = await Promise.all([
      forwardingAllowed(this.prisma, mailbox.organizationId),
      this.prisma.alias.findMany({
        where: {
          destinations: { has: mailbox.address },
          localPart: { not: '' },
          domain: { organizationId: mailbox.organizationId },
        },
        select: { source: true },
        orderBy: { source: 'asc' },
        take: 100,
      }),
    ]);
    return { address: mailbox.address, allowForwarding: allow, aliases: aliases.map((a) => a.source) };
  }
}

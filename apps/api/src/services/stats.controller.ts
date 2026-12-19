import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, Roles } from '../auth/decorators';
import { notFound } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import { UsageService } from '../mailboxes/usage.service';
import { QueueService } from '../queue/queue.service';
import { StatsOverviewDto, StatsOverviewQueryDto } from './services.dto';

@ApiTags('system')
@Controller('stats')
export class StatsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly usage: UsageService,
  ) {}

  /**
   * Totals for the dashboard, counted only over what the caller administers,
   * and only over one organisation when `organizationId` is given. The queue
   * size is server-wide and owner-only, whatever the filter.
   */
  @Roles(...ALL_ROLES)
  @Get('overview')
  async overview(@CurrentActor() actor: Actor, @Query() query: StatsOverviewQueryDto): Promise<StatsOverviewDto> {
    const orgId = query.organizationId ?? null;
    if (orgId) await this.assertVisible(actor, orgId);

    const orgWhere: Prisma.OrganizationWhereInput = orgId ? { AND: [actor.orgWhere(), { id: orgId }] } : actor.orgWhere();
    const domainWhere: Prisma.DomainWhereInput = orgId
      ? { AND: [actor.domainWhere(), { organizationId: orgId }] }
      : actor.domainWhere();
    const mailboxWhere: Prisma.MailboxWhereInput = orgId
      ? { AND: [actor.mailboxWhere(), { domain: { organizationId: orgId } }] }
      : actor.mailboxWhere();

    const [organizations, domains, addresses, snapshot, queueSize] = await Promise.all([
      this.prisma.organization.count({ where: orgWhere }),
      this.prisma.domain.count({ where: domainWhere }),
      // Usage is added up only over the caller's own mailboxes, so the total is scoped like everything else.
      this.prisma.mailbox.findMany({ where: mailboxWhere, select: { address: true } }),
      this.usage.snapshot(),
      // The queue holds every tenant's mail, so only the owner gets its size.
      actor.isOwner ? this.queue.sizeOrNull() : Promise.resolve(null),
    ]);
    return {
      organizationId: orgId,
      organizations,
      domains,
      mailboxes: addresses.length,
      storageUsedMb: this.usage.totalMb(snapshot, addresses.map((m) => m.address)),
      usageUpdatedAt: snapshot.updatedAt,
      queueSize,
    };
  }

  /** Owners see every organisation; others those they hold a role in. Anything else looks missing. */
  private async assertVisible(actor: Actor, organizationId: string): Promise<void> {
    const visible = actor.isOwner
      ? (await this.prisma.organization.count({ where: { id: organizationId } })) > 0
      : actor.roles.some((r) => r.role !== 'campaign_manager' && r.organizationId === organizationId);
    if (!visible) throw notFound('This organisation');
  }
}

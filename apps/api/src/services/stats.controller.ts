import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, Roles } from '../auth/decorators';
import { PrismaService } from '../infra/prisma.service';
import { UsageService } from '../mailboxes/usage.service';
import { QueueService } from '../queue/queue.service';
import { StatsOverviewDto } from './services.dto';

@ApiTags('system')
@Controller('stats')
export class StatsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly usage: UsageService,
  ) {}

  /** Totals for the dashboard, counted only over what the caller administers. */
  @Roles(...ALL_ROLES)
  @Get('overview')
  async overview(@CurrentActor() actor: Actor): Promise<StatsOverviewDto> {
    const [organizations, domains, addresses, snapshot, queueSize] = await Promise.all([
      this.prisma.organization.count({ where: actor.orgWhere() }),
      this.prisma.domain.count({ where: actor.domainWhere() }),
      // Usage is added up only over the caller's own mailboxes, so the total is scoped like everything else.
      this.prisma.mailbox.findMany({ where: actor.mailboxWhere(), select: { address: true } }),
      this.usage.snapshot(),
      // The queue holds every tenant's mail, so only the owner gets its size.
      actor.isOwner ? this.queue.sizeOrNull() : Promise.resolve(null),
    ]);
    return {
      organizations,
      domains,
      mailboxes: addresses.length,
      storageUsedMb: this.usage.totalMb(snapshot, addresses.map((m) => m.address)),
      usageUpdatedAt: snapshot.updatedAt,
      queueSize,
    };
  }
}

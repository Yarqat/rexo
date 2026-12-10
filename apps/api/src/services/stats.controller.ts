import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, Roles } from '../auth/decorators';
import { PrismaService } from '../infra/prisma.service';
import { QueueService } from '../queue/queue.service';
import { StatsOverviewDto } from './services.dto';

const MB = 1048576n;

@ApiTags('system')
@Controller('stats')
export class StatsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
  ) {}

  /** Totals for the dashboard, counted only over what the caller administers. */
  @Roles(...ALL_ROLES)
  @Get('overview')
  async overview(@CurrentActor() actor: Actor): Promise<StatsOverviewDto> {
    const [organizations, domains, mailboxes, storage, queueSize] = await Promise.all([
      this.prisma.organization.count({ where: actor.orgWhere() }),
      this.prisma.domain.count({ where: actor.domainWhere() }),
      this.prisma.mailbox.count({ where: actor.mailboxWhere() }),
      this.prisma.mailbox.aggregate({ where: actor.mailboxWhere(), _sum: { usedBytes: true } }),
      // The queue holds every tenant's mail, so only the owner gets its size.
      actor.isOwner ? this.queue.sizeOrNull() : Promise.resolve(null),
    ]);
    const used = storage._sum.usedBytes ?? 0n;
    return { organizations, domains, mailboxes, storageUsedMb: Number((used + MB - 1n) / MB), queueSize };
  }
}

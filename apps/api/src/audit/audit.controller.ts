import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import { Actor } from '../auth/actor';
import { CurrentActor, Roles } from '../auth/decorators';
import { validationFailed } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import { AuditListDto, AuditQueryDto } from './audit.dto';

@ApiTags('audit')
@Controller('audit')
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The audit log, newest first. The owner sees everything; an
   * organisation's administrator sees events that belong to their organisation.
   */
  @Roles('owner', 'org_admin')
  @Get()
  async list(@CurrentActor() actor: Actor, @Query() query: AuditQueryDto): Promise<AuditListDto> {
    const p = paging(query);
    const filters: Prisma.AuditEventWhereInput[] = [actor.auditWhere()];
    if (query.action) {
      filters.push(
        query.action.endsWith('*')
          ? { action: { startsWith: query.action.slice(0, -1) } }
          : { action: query.action },
      );
    }
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;
    if (from && to && from.getTime() > to.getTime()) {
      throw validationFailed({ from: 'The start date must be before the end date.' });
    }
    if (from) filters.push({ at: { gte: from } });
    if (to) filters.push({ at: { lte: to } });
    if (p.q) {
      filters.push({
        OR: [
          { actor: { contains: p.q, mode: 'insensitive' } },
          { target: { contains: p.q, mode: 'insensitive' } },
          { action: { contains: p.q.toLowerCase() } },
        ],
      });
    }
    const where: Prisma.AuditEventWhereInput = { AND: filters };
    const [rows, total] = await Promise.all([
      this.prisma.auditEvent.findMany({ where, orderBy: [{ at: 'desc' }, { id: 'desc' }], skip: p.skip, take: p.take }),
      this.prisma.auditEvent.count({ where }),
    ]);
    return pageOf(
      rows.map((row) => ({
        id: row.id,
        at: row.at,
        actor: row.actor,
        actorId: row.actorId,
        action: row.action,
        target: row.target,
        targetType: row.targetType,
        targetId: row.targetId,
        organizationId: row.organizationId,
        ip: row.ip,
      })),
      total,
      p,
    );
  }
}

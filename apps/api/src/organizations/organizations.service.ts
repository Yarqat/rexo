import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { AuditService, type AuditContext } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import { conflict, forbidden, notFound, validationFailed } from '../common/errors';
import { slugify } from '../common/names';
import { type ListQueryDto, pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import type {
  CreateOrganizationDto,
  OrganizationDto,
  OrganizationListDto,
  UpdateOrganizationDto,
} from './organizations.dto';

const WITH_COUNTS = {
  _count: { select: { domains: true } },
  domains: { select: { _count: { select: { mailboxes: true } } } },
} satisfies Prisma.OrganizationInclude;

type OrgRow = Prisma.OrganizationGetPayload<{ include: typeof WITH_COUNTS }>;

function toDto(row: OrgRow): OrganizationDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    suspended: row.suspended,
    createdAt: row.createdAt,
    counts: {
      domains: row._count.domains,
      mailboxes: row.domains.reduce((sum, d) => sum + d._count.mailboxes, 0),
    },
  };
}

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor, query: ListQueryDto): Promise<OrganizationListDto> {
    const p = paging(query);
    const where: Prisma.OrganizationWhereInput = {
      AND: [
        actor.orgWhere(),
        p.q
          ? { OR: [{ name: { contains: p.q, mode: 'insensitive' } }, { slug: { contains: p.q.toLowerCase() } }] }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.organization.findMany({ where, include: WITH_COUNTS, orderBy: { name: 'asc' }, skip: p.skip, take: p.take }),
      this.prisma.organization.count({ where }),
    ]);
    return pageOf(rows.map(toDto), total, p);
  }

  private async find(actor: Actor, id: string): Promise<OrgRow> {
    const row = await this.prisma.organization.findFirst({
      where: { AND: [actor.orgWhere(), { id }] },
      include: WITH_COUNTS,
    });
    if (!row) throw notFound('This organisation');
    return row;
  }

  async get(actor: Actor, id: string): Promise<OrganizationDto> {
    return toDto(await this.find(actor, id));
  }

  private async freeSlug(base: string): Promise<string> {
    for (let n = 1; n < 200; n += 1) {
      const candidate = n === 1 ? base : `${base.slice(0, 44)}-${n}`;
      const taken = await this.prisma.organization.count({ where: { slug: candidate } });
      if (taken === 0) return candidate;
    }
    throw conflict('slug_taken', 'Could not find a free short name. Enter one yourself.', { slug: 'Choose another short name.' });
  }

  async create(actor: Actor, dto: CreateOrganizationDto, ctx: AuditContext): Promise<OrganizationDto> {
    if (!actor.isOwner) throw forbidden('Only the server owner can add organisations.');
    const name = dto.name.trim();
    if (!name) throw validationFailed({ name: 'Enter a name for the organisation.' });

    let slug: string;
    if (dto.slug) {
      if ((await this.prisma.organization.count({ where: { slug: dto.slug } })) > 0) {
        throw conflict('slug_taken', 'Another organisation already uses this short name.', { slug: 'This short name is taken.' });
      }
      slug = dto.slug;
    } else {
      slug = await this.freeSlug(slugify(name));
    }

    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.organization.create({ data: { name, slug }, include: WITH_COUNTS });
      await this.audit.record(
        { action: 'organization.create', actor, targetType: 'organization', targetId: created.id, target: created.name, organizationId: created.id },
        ctx,
        tx,
      );
      return created;
    });
    return toDto(row);
  }

  async update(actor: Actor, id: string, dto: UpdateOrganizationDto, ctx: AuditContext): Promise<OrganizationDto> {
    const existing = await this.find(actor, id);
    // An organisation's own administrator may rename it, but suspending or
    // re-slugging it is the server owner's decision.
    if (!actor.isOwner && (dto.suspended !== undefined || dto.slug !== undefined)) {
      throw forbidden('Only the server owner can suspend an organisation or change its short name.');
    }
    const data: Prisma.OrganizationUpdateInput = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw validationFailed({ name: 'Enter a name for the organisation.' });
      data.name = name;
    }
    if (dto.slug !== undefined && dto.slug !== existing.slug) {
      if ((await this.prisma.organization.count({ where: { slug: dto.slug, id: { not: id } } })) > 0) {
        throw conflict('slug_taken', 'Another organisation already uses this short name.', { slug: 'This short name is taken.' });
      }
      data.slug = dto.slug;
    }
    if (dto.suspended !== undefined) data.suspended = dto.suspended;

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.organization.update({ where: { id: existing.id }, data, include: WITH_COUNTS });
      const action =
        dto.suspended !== undefined && dto.suspended !== existing.suspended
          ? dto.suspended
            ? 'organization.suspend'
            : 'organization.restore'
          : 'organization.update';
      await this.audit.record(
        { action, actor, targetType: 'organization', targetId: updated.id, target: updated.name, organizationId: updated.id, details: { changed: Object.keys(data) } },
        ctx,
        tx,
      );
      return updated;
    });
    return toDto(row);
  }

  async remove(actor: Actor, id: string, ctx: AuditContext): Promise<void> {
    if (!actor.isOwner) throw forbidden('Only the server owner can delete organisations.');
    const existing = await this.find(actor, id);
    if (existing._count.domains > 0) {
      throw conflict(
        'organization_not_empty',
        'This organisation still has domains. Delete its domains first, then delete the organisation.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.organization.delete({ where: { id: existing.id } });
      await this.audit.record(
        { action: 'organization.delete', actor, targetType: 'organization', targetId: existing.id, target: existing.name, organizationId: existing.id },
        ctx,
        tx,
      );
    });
  }
}

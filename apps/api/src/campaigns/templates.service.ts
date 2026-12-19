import { Injectable } from '@nestjs/common';
import type { CampaignTemplate, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { notFound } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import { PrismaService } from '../infra/prisma.service';
import type { CreateTemplateDto, OrgListQueryDto, TemplateDto, TemplateListDto, UpdateTemplateDto } from './campaigns.dto';
import { designUpdate, storedDesign } from './design';
import { orgFilter, resolveOrganization, scoped } from './scope';

function toDto(t: CampaignTemplate): TemplateDto {
  return {
    id: t.id,
    organizationId: t.organizationId,
    name: t.name,
    subject: t.subject,
    html: t.html,
    text: t.text,
    design: storedDesign(t.design),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async find(actor: Actor, id: string): Promise<CampaignTemplate> {
    const row = await this.prisma.campaignTemplate.findFirst({ where: scoped(actor, { id }) });
    if (!row) throw notFound('The template');
    return row;
  }

  async list(actor: Actor, query: OrgListQueryDto): Promise<TemplateListDto> {
    const p = paging(query);
    const where: Prisma.CampaignTemplateWhereInput = {
      ...orgFilter(actor, query.organizationId),
      ...(p.q ? { name: { contains: p.q, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaignTemplate.findMany({ where, orderBy: { updatedAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.campaignTemplate.count({ where }),
    ]);
    return pageOf(rows.map(toDto), total, p);
  }

  async get(actor: Actor, id: string): Promise<TemplateDto> {
    return toDto(await this.find(actor, id));
  }

  async create(actor: Actor, dto: CreateTemplateDto, ctx: RequestContext): Promise<TemplateDto> {
    const organizationId = await resolveOrganization(this.prisma, actor, dto.organizationId);
    const designed = designUpdate(dto.design);
    const row = await this.prisma.campaignTemplate.create({
      data: { organizationId, name: dto.name.trim(), subject: dto.subject ?? '', html: dto.html ?? '', text: dto.text ?? '', ...designed },
    });
    await this.audit.record({ action: 'campaigns.template.create', actor, targetType: 'campaign_template', targetId: row.id, target: row.name, organizationId }, ctx);
    return toDto(row);
  }

  async update(actor: Actor, id: string, dto: UpdateTemplateDto, ctx: RequestContext): Promise<TemplateDto> {
    const row = await this.find(actor, id);
    const updated = await this.prisma.campaignTemplate.update({
      where: { id: row.id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.subject !== undefined ? { subject: dto.subject } : {}),
        ...(dto.html !== undefined ? { html: dto.html } : {}),
        ...(dto.text !== undefined ? { text: dto.text } : {}),
        // Last: a design replaces any HTML sent with it.
        ...designUpdate(dto.design),
      },
    });
    await this.audit.record(
      { action: 'campaigns.template.update', actor, targetType: 'campaign_template', targetId: row.id, target: updated.name, organizationId: row.organizationId },
      ctx,
    );
    return toDto(updated);
  }

  async remove(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const row = await this.find(actor, id);
    await this.prisma.campaignTemplate.delete({ where: { id: row.id } });
    await this.audit.record(
      { action: 'campaigns.template.delete', actor, targetType: 'campaign_template', targetId: row.id, target: row.name, organizationId: row.organizationId },
      ctx,
    );
  }
}

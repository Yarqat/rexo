import { Injectable } from '@nestjs/common';
import { Prisma, type CampaignSegment } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { conflict, notFound, validationFailed } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import { campaignIdsOf, cleanRule, eligibleWhere, type SegmentCondition, type SegmentRule, storedRule } from './lib/segments';
import { ListsService } from './lists.service';
import { scoped } from './scope';
import type { CreateSegmentDto, ListFieldsDto, SegmentCountDto, SegmentDto, SegmentListDto, SegmentRuleDto, UpdateSegmentDto } from './segments.dto';

const ACTIVE = ['scheduled', 'sending', 'paused'];

type Db = PrismaService | Prisma.TransactionClient;

/** How many people on a list a campaign could go to, narrowed by a segment when given. */
export async function countEligible(db: Db, listId: string, skipRisky: boolean, segment: SegmentRule | null | undefined, now = new Date()): Promise<number> {
  const rows = await db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM campaign_subscribers s WHERE ${eligibleWhere(listId, skipRisky, segment, now)}`;
  return Number(rows[0]?.n ?? 0);
}

/** A campaign's segment rule: undefined for the whole list, null for a segment that cannot be read (matches nobody). */
export async function segmentRuleOf(db: Db, segmentId: string | null): Promise<SegmentRule | null | undefined> {
  if (!segmentId) return undefined;
  const segment = await db.campaignSegment.findUnique({ where: { id: segmentId } });
  return segment ? storedRule(segment.match, segment.conditions) : null;
}

/**
 * Segments: saved parts of a list. Conditions are checked here and
 * evaluated in SQL (lib/segments.ts), so counting never loads a list.
 */
@Injectable()
export class SegmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly lists: ListsService,
  ) {}

  private rule(dto: { match?: string; conditions?: unknown }, current?: CampaignSegment): SegmentRule {
    const result = cleanRule(dto.match ?? current?.match, dto.conditions ?? current?.conditions);
    if (!result.ok) throw validationFailed({ [result.field]: result.message });
    return result.value;
  }

  /** A "campaign" condition must name a campaign of the same organisation. */
  private async checkCampaigns(rule: SegmentRule, organizationId: string): Promise<void> {
    const ids = campaignIdsOf(rule);
    if (ids.length === 0) return;
    const found = await this.prisma.campaign.count({ where: { id: { in: ids }, organizationId } });
    if (found !== ids.length) throw validationFailed({ conditions: 'Choose one of this organisation’s campaigns.' });
  }

  private async toDto(row: CampaignSegment): Promise<SegmentDto> {
    const [count, activeCampaigns] = await Promise.all([
      countEligible(this.prisma, row.listId, false, storedRule(row.match, row.conditions)),
      this.prisma.campaign.count({ where: { segmentId: row.id, status: { in: ACTIVE } } }),
    ]);
    return {
      id: row.id,
      organizationId: row.organizationId,
      listId: row.listId,
      name: row.name,
      match: row.match,
      conditions: (Array.isArray(row.conditions) ? row.conditions : []) as unknown as SegmentCondition[],
      count,
      activeCampaigns,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async find(actor: Actor, id: string): Promise<CampaignSegment> {
    const row = await this.prisma.campaignSegment.findFirst({ where: scoped(actor, { id }) });
    if (!row) throw notFound('The segment');
    return row;
  }

  async list(actor: Actor, listId: string): Promise<SegmentListDto> {
    const list = await this.lists.findList(actor, listId);
    const rows = await this.prisma.campaignSegment.findMany({ where: { listId: list.id }, orderBy: { name: 'asc' }, take: 200 });
    return { items: await Promise.all(rows.map((r) => this.toDto(r))) };
  }

  async get(actor: Actor, id: string): Promise<SegmentDto> {
    return this.toDto(await this.find(actor, id));
  }

  /** The live count while a segment is being edited. Nothing is saved. */
  async count(actor: Actor, listId: string, dto: SegmentRuleDto): Promise<SegmentCountDto> {
    const list = await this.lists.findList(actor, listId);
    const rule = this.rule(dto);
    await this.checkCampaigns(rule, list.organizationId);
    const [count, total] = await Promise.all([countEligible(this.prisma, list.id, false, rule), countEligible(this.prisma, list.id, false, undefined)]);
    return { count, total };
  }

  /** Merge field names used on the list, for the condition builder. */
  async fields(actor: Actor, listId: string): Promise<ListFieldsDto> {
    const list = await this.lists.findList(actor, listId);
    const rows = await this.prisma.$queryRaw<Array<{ key: string }>>`
      SELECT DISTINCT k AS key FROM campaign_subscribers s, jsonb_object_keys(CASE WHEN jsonb_typeof(s.fields) = 'object' THEN s.fields ELSE '{}'::jsonb END) AS k
      WHERE s.list_id = ${list.id}::uuid
      ORDER BY k LIMIT 100`;
    return { fields: rows.map((r) => r.key) };
  }

  async create(actor: Actor, listId: string, dto: CreateSegmentDto, ctx: RequestContext): Promise<SegmentDto> {
    const list = await this.lists.findList(actor, listId);
    const rule = this.rule(dto);
    await this.checkCampaigns(rule, list.organizationId);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.campaignSegment.create({
        data: {
          organizationId: list.organizationId,
          listId: list.id,
          name: dto.name.trim(),
          match: rule.match,
          conditions: rule.conditions as unknown as Prisma.InputJsonValue,
          createdBy: actor.email,
        },
      });
      await this.audit.record(
        { action: 'campaigns.segment.create', actor, targetType: 'campaign_segment', targetId: created.id, target: created.name, organizationId: created.organizationId, details: { listId: list.id } },
        ctx,
        tx,
      );
      return created;
    });
    return this.toDto(row);
  }

  async update(actor: Actor, id: string, dto: UpdateSegmentDto, ctx: RequestContext): Promise<SegmentDto> {
    const row = await this.find(actor, id);
    const rule = dto.match !== undefined || dto.conditions !== undefined ? this.rule(dto, row) : null;
    if (rule) await this.checkCampaigns(rule, row.organizationId);
    const updated = await this.prisma.campaignSegment.update({
      where: { id: row.id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(rule ? { match: rule.match, conditions: rule.conditions as unknown as Prisma.InputJsonValue } : {}),
      },
    });
    await this.audit.record({ action: 'campaigns.segment.update', actor, targetType: 'campaign_segment', targetId: row.id, target: updated.name, organizationId: row.organizationId }, ctx);
    return this.toDto(updated);
  }

  /**
   * Refused while a scheduled, sending or paused campaign uses the segment.
   * Drafts that use it go back to the whole list; finished campaigns keep
   * the segment's name for their reports.
   */
  async remove(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const row = await this.find(actor, id);
    const inUse = () => conflict('segment_in_use', `"${row.name}" is used by a campaign that is scheduled, sending or paused. Cancel that campaign or choose another segment for it first.`);
    const active =
      (await this.prisma.campaign.findFirst({ where: { segmentId: row.id, status: { in: ACTIVE } }, select: { name: true, status: true } })) ??
      // Also as an extra segment or an exclusion (campaign_audiences; drafts simply lose it).
      (await this.prisma.campaignAudience.findFirst({ where: { segmentId: row.id, campaign: { status: { in: ACTIVE } } }, select: { campaign: { select: { name: true, status: true } } } }))?.campaign;
    if (active) {
      throw conflict(
        'segment_in_use',
        `"${row.name}" is used by the campaign "${active.name}", which is ${active.status}. Cancel that campaign or choose another segment for it first.`,
      );
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.campaign.updateMany({ where: { segmentId: row.id, status: 'draft' }, data: { segmentId: null, segmentName: '' } });
        await tx.campaign.updateMany({ where: { segmentId: row.id, status: { in: ['sent', 'cancelled'] }, segmentName: '' }, data: { segmentName: row.name } });
        await tx.campaign.updateMany({ where: { segmentId: row.id, status: { in: ['sent', 'cancelled'] } }, data: { segmentId: null } });
        await tx.campaignSegment.delete({ where: { id: row.id } });
        await this.audit.record({ action: 'campaigns.segment.delete', actor, targetType: 'campaign_segment', targetId: row.id, target: row.name, organizationId: row.organizationId }, ctx, tx);
      });
    } catch (err) {
      // A campaign was scheduled with it in the meantime: the foreign key refuses.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') throw inUse();
      throw err;
    }
  }
}

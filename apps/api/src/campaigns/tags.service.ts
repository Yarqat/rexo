import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { conflict, notFound, validationFailed } from '../common/errors';
import { PrismaService } from '../infra/prisma.service';
import type { SubscriberDto } from './campaigns.dto';
import { normalizeEmail } from './lib/addresses';
import { EVENT_KEY_RE } from './lib/workflow-graph';
import { ListsService } from './lists.service';
import { orgFilter, resolveOrganization, scoped } from './scope';
import { addTags, cleanTagNames, ensureTags, recordSignals, removeTags } from './tags';
import type { CampaignEventDto, CampaignEventResultDto, CampaignTagDto, SubscriberTagsDto, TagInputDto } from './workflows.dto';

const MAX_PROPERTIES = 30;

/** Subscriber tags (organisation-wide names) and events posted for workflows. */
@Injectable()
export class TagsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly lists: ListsService,
  ) {}

  async list(actor: Actor, organizationId?: string): Promise<CampaignTagDto[]> {
    const tags = await this.prisma.campaignTag.findMany({ where: orgFilter(actor, organizationId), orderBy: { key: 'asc' }, take: 1000 });
    const counts = tags.length ? await this.prisma.campaignSubscriberTag.groupBy({ by: ['tagId'], where: { tagId: { in: tags.map((t) => t.id) } }, _count: { _all: true } }) : [];
    return tags.map((t) => ({ id: t.id, organizationId: t.organizationId, name: t.name, subscribers: counts.find((c) => c.tagId === t.id)?._count._all ?? 0, createdAt: t.createdAt }));
  }

  async create(actor: Actor, dto: TagInputDto, ctx: RequestContext): Promise<CampaignTagDto> {
    const organizationId = await resolveOrganization(this.prisma, actor, dto.organizationId);
    const [name] = cleanTagNames([dto.name], 'name');
    if (!name) throw validationFailed({ name: 'Enter the tag.' });
    if (await this.prisma.campaignTag.findUnique({ where: { organizationId_key: { organizationId, key: name.toLowerCase() } } })) {
      throw conflict('tag_exists', `The tag ${name} already exists.`, { name: 'This tag already exists.' });
    }
    const [tag] = await ensureTags(this.prisma, organizationId, [name]);
    await this.audit.record({ action: 'campaigns.tag.create', actor, targetType: 'campaign_tag', targetId: tag?.id, target: name, organizationId }, ctx);
    return { id: tag?.id as string, organizationId, name, subscribers: 0, createdAt: new Date() };
  }

  async remove(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const tag = await this.prisma.campaignTag.findFirst({ where: scoped(actor, { id }) });
    if (!tag) throw notFound('The tag');
    await this.prisma.campaignTag.delete({ where: { id: tag.id } });
    await this.audit.record({ action: 'campaigns.tag.delete', actor, targetType: 'campaign_tag', targetId: tag.id, target: tag.name, organizationId: tag.organizationId }, ctx);
  }

  async setOnSubscriber(actor: Actor, subscriberId: string, dto: SubscriberTagsDto, ctx: RequestContext): Promise<SubscriberDto> {
    const subscriber = await this.lists.findSubscriber(actor, subscriberId);
    const add = cleanTagNames(dto.add, 'add');
    const remove = cleanTagNames(dto.remove, 'remove');
    await this.prisma.$transaction(async (tx) => {
      await removeTags(tx, subscriber.organizationId, [subscriber.id], remove);
      await addTags(tx, [subscriber], add);
      await this.audit.record(
        { action: 'campaigns.subscriber.tags', actor, targetType: 'campaign_subscriber', targetId: subscriber.id, target: subscriber.email, organizationId: subscriber.organizationId, details: { add, remove } },
        ctx,
        tx,
      );
    });
    return this.lists.subscriberView(subscriber);
  }

  /**
   * Records an event about a person for workflows with an event trigger.
   * Accepted whether or not the address is a subscriber yet (it is only
   * used for subscribers of the workflows' lists).
   */
  async postEvent(actor: Actor, dto: CampaignEventDto): Promise<CampaignEventResultDto> {
    const organizationId = await resolveOrganization(this.prisma, actor, dto.organizationId);
    const email = normalizeEmail(dto.email);
    if (!email) throw validationFailed({ email: 'Enter a valid email address.' });
    const properties: Record<string, string | number | boolean> = {};
    const entries = Object.entries(dto.properties ?? {});
    if (entries.length > MAX_PROPERTIES) throw validationFailed({ properties: `Send at most ${MAX_PROPERTIES} properties.` });
    for (const [key, value] of entries) {
      if (!EVENT_KEY_RE.test(key)) throw validationFailed({ properties: `"${key.slice(0, 64)}" cannot be a property name. Use letters, digits, dots, dashes and underscores.` });
      if (typeof value === 'string') properties[key] = value.slice(0, 500);
      else if (typeof value === 'number' && Number.isFinite(value)) properties[key] = value;
      else if (typeof value === 'boolean') properties[key] = value;
      else throw validationFailed({ properties: `The property "${key}" must be text, a number or true/false.` });
    }
    const subscribers = await this.prisma.campaignSubscriber.findMany({ where: { organizationId, email }, select: { id: true } });
    await recordSignals(this.prisma, [{ organizationId, subscriberId: subscribers[0]?.id ?? null, email, kind: 'event', name: dto.name, data: properties }]);
    return { accepted: true, subscribers: subscribers.length };
  }
}

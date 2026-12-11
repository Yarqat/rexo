import { Injectable } from '@nestjs/common';
import type { Campaign, CampaignList, CampaignSendingDomain, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { Actor } from '../auth/actor';
import type { RequestContext } from '../auth/decorators';
import { conflict, notFound, tooManyRequests, unprocessable, validationFailed } from '../common/errors';
import { pageOf, paging } from '../common/pagination.dto';
import type { DnsRecordResult } from '../domains/dns-health.service';
import { EventsService } from '../events/events.service';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis.service';
import type {
  CampaignDto,
  CampaignListQueryDto,
  CampaignPageDto,
  CreateCampaignDto,
  PreviewCampaignDto,
  PreviewDto,
  RecipientListDto,
  RecipientListQueryDto,
  ReportDto,
  ScheduleCampaignDto,
  TestSendDto,
  TestSendResultDto,
  UpdateCampaignDto,
} from './campaigns.dto';
import { normalizeEmail, PROVIDERS } from './lib/addresses';
import { mergeTags, renderFor } from './lib/render';
import { SmtpError } from './lib/smtp';
import { CampaignEngine, sendingAllowed } from './engine.service';
import { CampaignMailer } from './mailer.service';
import { REQUIRED_DNS } from './sending-domains.service';
import { orgFilter, scoped } from './scope';
import { CampaignsSupport } from './support.service';

type Row = Campaign & { list: CampaignList; sendingDomain: CampaignSendingDomain };

const KNOWN_TAGS = new Set(['email', 'name', 'first_name', 'unsubscribe_url', 'postal_address', 'list_name']);
const EDITABLE = ['draft', 'scheduled'];

@Injectable()
export class CampaignsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly redis: RedisService,
    private readonly engine: CampaignEngine,
    private readonly mailer: CampaignMailer,
    private readonly support: CampaignsSupport,
  ) {}

  private async toDto(row: Row): Promise<CampaignDto> {
    const sent = row.status === 'draft' ? 0 : await this.prisma.campaignMessage.count({ where: { campaignId: row.id, status: 'sent' } });
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      listId: row.listId,
      listName: row.list.name,
      sendingDomainId: row.sendingDomainId,
      sendingDomain: row.sendingDomain.name,
      subject: row.subject,
      fromName: row.fromName,
      fromLocalPart: row.fromLocalPart,
      fromAddress: `${row.fromLocalPart}@${row.sendingDomain.name}`,
      replyTo: row.replyTo,
      html: row.html,
      text: row.text,
      status: row.status,
      scheduledAt: row.scheduledAt,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      pausedReason: row.pausedReason,
      waitingReason: row.waitingReason,
      trackOpens: row.trackOpens,
      trackClicks: row.trackClicks,
      skipRisky: row.skipRisky,
      totalRecipients: row.totalRecipients,
      sent,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    };
  }

  async find(actor: Actor, id: string): Promise<Row> {
    const row = await this.prisma.campaign.findFirst({ where: scoped(actor, { id }), include: { list: true, sendingDomain: true } });
    if (!row) throw notFound('The campaign');
    return row;
  }

  async list(actor: Actor, query: CampaignListQueryDto): Promise<CampaignPageDto> {
    const p = paging(query);
    const where: Prisma.CampaignWhereInput = {
      ...orgFilter(actor, query.organizationId),
      ...(query.status ? { status: query.status } : {}),
      ...(p.q ? { OR: [{ name: { contains: p.q, mode: 'insensitive' } }, { subject: { contains: p.q, mode: 'insensitive' } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.campaign.findMany({ where, include: { list: true, sendingDomain: true }, orderBy: { createdAt: 'desc' }, skip: p.skip, take: p.take }),
      this.prisma.campaign.count({ where }),
    ]);
    return pageOf(await Promise.all(rows.map((r) => this.toDto(r))), total, p);
  }

  async get(actor: Actor, id: string): Promise<CampaignDto> {
    return this.toDto(await this.find(actor, id));
  }

  private async listAndDomain(actor: Actor, listId: string, sendingDomainId: string): Promise<{ list: CampaignList; domain: CampaignSendingDomain }> {
    const list = await this.prisma.campaignList.findFirst({ where: scoped(actor, { id: listId }) });
    if (!list) throw validationFailed({ listId: 'Choose one of your lists.' });
    const domain = await this.prisma.campaignSendingDomain.findFirst({ where: { id: sendingDomainId, organizationId: list.organizationId } });
    if (!domain) throw validationFailed({ sendingDomainId: 'Choose a sending domain of the same organisation as the list.' });
    return { list, domain };
  }

  private checkReplyTo(value: string | undefined): string | undefined {
    if (value === undefined || value.trim() === '') return value === undefined ? undefined : '';
    const email = normalizeEmail(value);
    if (!email) throw validationFailed({ replyTo: 'Enter a valid email address for replies, or leave it empty.' });
    return email;
  }

  async create(actor: Actor, dto: CreateCampaignDto, ctx: RequestContext): Promise<CampaignDto> {
    const { list, domain } = await this.listAndDomain(actor, dto.listId, dto.sendingDomainId);
    if (dto.organizationId && dto.organizationId !== list.organizationId) {
      throw validationFailed({ listId: 'This list belongs to another organisation.' });
    }
    const template = dto.templateId ? await this.prisma.campaignTemplate.findFirst({ where: { id: dto.templateId, organizationId: list.organizationId } }) : null;
    if (dto.templateId && !template) throw validationFailed({ templateId: 'Choose one of this organisation’s templates.' });
    const replyTo = this.checkReplyTo(dto.replyTo) ?? '';
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.campaign.create({
        data: {
          organizationId: list.organizationId,
          listId: list.id,
          sendingDomainId: domain.id,
          name: dto.name.trim(),
          subject: dto.subject ?? template?.subject ?? '',
          fromName: dto.fromName?.trim() ?? list.fromName,
          fromLocalPart: dto.fromLocalPart,
          replyTo,
          html: dto.html ?? template?.html ?? '',
          text: dto.text ?? template?.text ?? '',
          trackOpens: dto.trackOpens ?? false,
          trackClicks: dto.trackClicks ?? false,
          skipRisky: dto.skipRisky ?? false,
          createdBy: actor.email,
        },
        include: { list: true, sendingDomain: true },
      });
      await this.audit.record({ action: 'campaigns.campaign.create', actor, targetType: 'campaign', targetId: created.id, target: created.name, organizationId: created.organizationId }, ctx, tx);
      await this.events.emit('campaign.created', { id: created.id, name: created.name }, { organizationId: created.organizationId }, tx);
      return created;
    });
    return this.toDto(row);
  }

  async update(actor: Actor, id: string, dto: UpdateCampaignDto, ctx: RequestContext): Promise<CampaignDto> {
    const row = await this.find(actor, id);
    if (!EDITABLE.includes(row.status)) {
      throw conflict('campaign_not_editable', 'Only a draft or a scheduled campaign can be changed. Duplicate it into a new draft instead.');
    }
    if (dto.listId || dto.sendingDomainId) {
      const { list, domain } = await this.listAndDomain(actor, dto.listId ?? row.listId, dto.sendingDomainId ?? row.sendingDomainId);
      if (list.organizationId !== row.organizationId || domain.organizationId !== row.organizationId) {
        throw validationFailed({ listId: 'The list and sending domain must belong to the campaign’s organisation.' });
      }
    }
    const replyTo = this.checkReplyTo(dto.replyTo);
    const updated = await this.prisma.campaign.update({
      where: { id: row.id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.listId !== undefined ? { listId: dto.listId } : {}),
        ...(dto.sendingDomainId !== undefined ? { sendingDomainId: dto.sendingDomainId } : {}),
        ...(dto.subject !== undefined ? { subject: dto.subject } : {}),
        ...(dto.fromName !== undefined ? { fromName: dto.fromName.trim() } : {}),
        ...(dto.fromLocalPart !== undefined ? { fromLocalPart: dto.fromLocalPart } : {}),
        ...(replyTo !== undefined ? { replyTo } : {}),
        ...(dto.html !== undefined ? { html: dto.html } : {}),
        ...(dto.text !== undefined ? { text: dto.text } : {}),
        ...(dto.trackOpens !== undefined ? { trackOpens: dto.trackOpens } : {}),
        ...(dto.trackClicks !== undefined ? { trackClicks: dto.trackClicks } : {}),
        ...(dto.skipRisky !== undefined ? { skipRisky: dto.skipRisky } : {}),
      },
      include: { list: true, sendingDomain: true },
    });
    await this.audit.record({ action: 'campaigns.campaign.update', actor, targetType: 'campaign', targetId: row.id, target: updated.name, organizationId: row.organizationId }, ctx);
    return this.toDto(updated);
  }

  async remove(actor: Actor, id: string, ctx: RequestContext): Promise<void> {
    const row = await this.find(actor, id);
    if (['scheduled', 'sending', 'paused'].includes(row.status)) {
      throw conflict('campaign_active', 'Cancel this campaign before deleting it.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.campaign.delete({ where: { id: row.id } });
      await this.audit.record({ action: 'campaigns.campaign.delete', actor, targetType: 'campaign', targetId: row.id, target: row.name, organizationId: row.organizationId }, ctx, tx);
    });
  }

  async preview(actor: Actor, id: string, dto: PreviewCampaignDto): Promise<PreviewDto> {
    const row = await this.find(actor, id);
    const subscriber = dto.subscriberId
      ? await this.prisma.campaignSubscriber.findFirst({ where: { id: dto.subscriberId, listId: row.listId } })
      : await this.prisma.campaignSubscriber.findFirst({ where: { listId: row.listId, status: 'subscribed' }, orderBy: { createdAt: 'asc' } });
    if (dto.subscriberId && !subscriber) throw validationFailed({ subscriberId: 'This person is not on the campaign’s list.' });
    const fields = (subscriber?.fields ?? {}) as Record<string, unknown>;
    const content = renderFor(
      { subject: row.subject, html: row.html, text: row.text },
      {
        email: subscriber?.email ?? `someone@${row.sendingDomain.name}`,
        name: subscriber?.name ?? 'Alex Example',
        fields,
        unsubscribeUrl: this.support.publicLink('unsubscribe/test'),
        postalAddress: row.list.postalAddress,
        listName: row.list.name,
      },
    );
    const seenFields = new Set<string>();
    const sample = await this.prisma.campaignSubscriber.findMany({ where: { listId: row.listId }, select: { fields: true }, take: 200 });
    for (const s of sample) for (const key of Object.keys((s.fields ?? {}) as object)) seenFields.add(key.toLowerCase());
    const unknownTags = [...new Set([...mergeTags(row.subject), ...mergeTags(row.html), ...mergeTags(row.text)])].filter(
      (tag) => !KNOWN_TAGS.has(tag) && !seenFields.has(tag.replace(/^fields\./, '')),
    );
    return { ...content, unknownTags, recipients: await this.engine.eligibleCount(row) };
  }

  /** Problems that stop a campaign from being sent, in plain words. */
  private async preflight(row: Row): Promise<void> {
    const problems: string[] = [];
    if (!row.subject.trim()) problems.push('Add a subject.');
    if (!row.html.trim() && !row.text.trim()) problems.push('Write the message.');
    if (!row.list.postalAddress.trim()) problems.push(`Add a postal address to the list "${row.list.name}". It appears in every message, as anti-spam laws require.`);
    const records = Array.isArray(row.sendingDomain.dnsRecords) ? (row.sendingDomain.dnsRecords as unknown as DnsRecordResult[]) : [];
    const failing = REQUIRED_DNS.filter((type) => records.find((r) => r.type === type)?.status !== 'ok');
    if (!row.sendingDomain.verifiedAt || failing.length > 0) {
      problems.push(`${row.sendingDomain.name} is not ready to send: check its DNS records (${(failing.length ? failing : REQUIRED_DNS).join(', ')}) on the sending domain's page.`);
    } else if (!(await sendingAllowed(this.prisma, row.sendingDomain.id))) {
      problems.push(`${row.sendingDomain.name} cannot send while its domain or organisation is suspended, or while its domain is not verified.`);
    }
    if (problems.length > 0) throw unprocessable('campaign_not_ready', problems.join(' '));
    if ((await this.engine.eligibleCount(row)) === 0) {
      throw unprocessable('no_recipients', `Nobody on "${row.list.name}" can receive this campaign: the list has no subscribed addresses that are not suppressed.`);
    }
  }

  async schedule(actor: Actor, id: string, dto: ScheduleCampaignDto, ctx: RequestContext): Promise<CampaignDto> {
    const row = await this.find(actor, id);
    if (!EDITABLE.includes(row.status)) throw conflict('campaign_not_editable', 'This campaign has already started, finished or been cancelled.');
    const at = dto.at ? new Date(dto.at) : new Date();
    if (dto.at) {
      if (at.getTime() < Date.now() - 60_000) throw validationFailed({ at: 'Choose a time in the future, or leave it empty to send now.' });
      if (at.getTime() > Date.now() + 366 * 24 * 3600 * 1000) throw validationFailed({ at: 'Choose a time within the next year.' });
    }
    await this.preflight(row);
    await this.prisma.campaign.update({ where: { id: row.id }, data: { status: 'scheduled', scheduledAt: at } });
    await this.audit.record(
      { action: 'campaigns.campaign.schedule', actor, targetType: 'campaign', targetId: row.id, target: row.name, organizationId: row.organizationId, details: { at: at.toISOString() } },
      ctx,
    );
    await this.events.emitQuietly('campaign.scheduled', { id: row.id, name: row.name, at: at.toISOString() }, { organizationId: row.organizationId });
    if (at.getTime() <= Date.now()) await this.engine.start(row.id);
    return this.get(actor, id);
  }

  async pause(actor: Actor, id: string, ctx: RequestContext): Promise<CampaignDto> {
    const row = await this.find(actor, id);
    const done = await this.prisma.campaign.updateMany({
      where: { id: row.id, status: 'sending' },
      data: { status: 'paused', pausedReason: `Paused by ${actor.email}.`, waitingReason: '' },
    });
    if (done.count === 0) throw conflict('campaign_not_sending', 'Only a campaign that is sending can be paused.');
    await this.audit.record({ action: 'campaigns.campaign.pause', actor, targetType: 'campaign', targetId: row.id, target: row.name, organizationId: row.organizationId }, ctx);
    await this.events.emitQuietly('campaign.paused', { id: row.id, name: row.name, automatic: false }, { organizationId: row.organizationId });
    return this.get(actor, id);
  }

  async resume(actor: Actor, id: string, ctx: RequestContext): Promise<CampaignDto> {
    const row = await this.find(actor, id);
    const done = await this.prisma.campaign.updateMany({ where: { id: row.id, status: 'paused' }, data: { status: 'sending', pausedReason: '' } });
    if (done.count === 0) throw conflict('campaign_not_paused', 'Only a paused campaign can be resumed.');
    await this.audit.record(
      { action: 'campaigns.campaign.resume', actor, targetType: 'campaign', targetId: row.id, target: row.name, organizationId: row.organizationId, details: { pausedReason: row.pausedReason } },
      ctx,
    );
    await this.events.emitQuietly('campaign.resumed', { id: row.id, name: row.name }, { organizationId: row.organizationId });
    await this.engine.enqueue(row.id);
    return this.get(actor, id);
  }

  async cancel(actor: Actor, id: string, ctx: RequestContext): Promise<CampaignDto> {
    const row = await this.find(actor, id);
    await this.prisma.$transaction(async (tx) => {
      const done = await tx.campaign.updateMany({
        where: { id: row.id, status: { in: ['scheduled', 'sending', 'paused'] } },
        data: { status: 'cancelled', finishedAt: new Date(), waitingReason: '' },
      });
      if (done.count === 0) throw conflict('campaign_not_active', 'Only a scheduled, sending or paused campaign can be cancelled.');
      await tx.campaignMessage.updateMany({ where: { campaignId: row.id, status: 'queued' }, data: { status: 'skipped', detail: 'The campaign was cancelled.' } });
      await this.audit.record({ action: 'campaigns.campaign.cancel', actor, targetType: 'campaign', targetId: row.id, target: row.name, organizationId: row.organizationId }, ctx, tx);
      await this.events.emit('campaign.cancelled', { id: row.id, name: row.name }, { organizationId: row.organizationId }, tx);
    });
    return this.get(actor, id);
  }

  async testSend(actor: Actor, id: string, dto: TestSendDto, ctx: RequestContext): Promise<TestSendResultDto> {
    const row = await this.find(actor, id);
    if (!row.sendingDomain.verifiedAt) {
      throw unprocessable('domain_not_ready', `${row.sendingDomain.name} is not verified yet. Check its DNS records first.`);
    }
    if (!(await sendingAllowed(this.prisma, row.sendingDomain.id))) {
      throw unprocessable('domain_not_ready', `${row.sendingDomain.name} cannot send while its domain or organisation is suspended, or while its domain is not verified.`);
    }
    const addresses = dto.to.map((to) => ({ raw: to, email: normalizeEmail(to) }));
    const invalid = addresses.find((a) => !a.email);
    if (invalid) throw validationFailed({ to: `${invalid.raw.slice(0, 100)} is not a valid email address.` });
    const hits = await this.redis.hit(`campaigns:test:${row.id}`, 3600);
    if (hits.count > 20) throw tooManyRequests('Test messages for this campaign are limited to 20 an hour. Try again later.', hits.ttl);
    const domain = row.sendingDomain.name;
    const result: TestSendResultDto = { sent: [], failed: [] };
    for (const { email } of addresses) {
      const to = email as string;
      const content = renderFor(
        { subject: row.subject || '(no subject)', html: row.html, text: row.text },
        { email: to, name: '', fields: {}, unsubscribeUrl: this.support.publicLink('unsubscribe/test'), postalAddress: row.list.postalAddress, listName: row.list.name },
      );
      try {
        await this.mailer.sendSingle(
          {
            from: { name: row.fromName, address: `${row.fromLocalPart}@${domain}` },
            to,
            replyTo: row.replyTo || undefined,
            subject: `[Test] ${content.subject}`,
            html: content.html,
            text: content.text,
            messageId: this.mailer.messageId(crypto.randomUUID(), domain),
            headers: [['X-Rexo-Test', 'yes']],
          },
          this.mailer.systemBounceAddress(domain),
        );
        result.sent.push(to);
      } catch (err) {
        result.failed.push({ to, message: err instanceof SmtpError ? `The mail server did not accept it: ${err.message}` : 'The mail server could not be reached.' });
      }
    }
    await this.audit.record(
      { action: 'campaigns.campaign.test_send', actor, targetType: 'campaign', targetId: row.id, target: row.name, organizationId: row.organizationId, details: { to: result.sent } },
      ctx,
    );
    return result;
  }

  async report(actor: Actor, id: string): Promise<ReportDto> {
    const row = await this.find(actor, id);
    const [byStatus, byDelivery, byBounce, complained, unsubscribed, providers, opens, clicks, links] = await Promise.all([
      this.prisma.campaignMessage.groupBy({ by: ['status'], where: { campaignId: row.id }, _count: { _all: true } }),
      this.prisma.campaignMessage.groupBy({ by: ['delivery'], where: { campaignId: row.id }, _count: { _all: true } }),
      this.prisma.campaignMessage.groupBy({ by: ['bounceType'], where: { campaignId: row.id, delivery: 'bounced' }, _count: { _all: true } }),
      this.prisma.campaignMessage.count({ where: { campaignId: row.id, complainedAt: { not: null } } }),
      this.prisma.campaignMessage.count({ where: { campaignId: row.id, unsubscribedAt: { not: null } } }),
      this.prisma.campaignMessage.groupBy({ by: ['provider', 'delivery'], where: { campaignId: row.id, status: 'sent' }, _count: { _all: true } }),
      row.trackOpens ? this.prisma.campaignMessage.aggregate({ where: { campaignId: row.id, openCount: { gt: 0 } }, _count: { _all: true }, _sum: { openCount: true } }) : null,
      row.trackClicks ? this.prisma.campaignMessage.aggregate({ where: { campaignId: row.id, clickCount: { gt: 0 } }, _count: { _all: true }, _sum: { clickCount: true } }) : null,
      row.trackClicks ? this.prisma.campaignLink.findMany({ where: { campaignId: row.id }, orderBy: { clicks: 'desc' }, take: 50 }) : [],
    ]);
    const status = (s: string): number => byStatus.find((g) => g.status === s)?._count._all ?? 0;
    const delivery = (s: string): number => byDelivery.find((g) => g.delivery === s)?._count._all ?? 0;
    const providerComplaints = await this.prisma.campaignMessage.groupBy({
      by: ['provider'],
      where: { campaignId: row.id, complainedAt: { not: null } },
      _count: { _all: true },
    });
    return {
      campaignId: row.id,
      status: row.status,
      recipients: row.totalRecipients,
      queued: status('queued') + status('sending'),
      sent: status('sent'),
      failed: status('failed'),
      skipped: status('skipped'),
      delivered: delivery('delivered'),
      deferred: delivery('deferred'),
      bounced: delivery('bounced'),
      hardBounced: byBounce.find((g) => g.bounceType === 'hard')?._count._all ?? 0,
      softBounced: byBounce.find((g) => g.bounceType === 'soft')?._count._all ?? 0,
      complained,
      unsubscribed,
      opens: opens ? { unique: opens._count._all, total: opens._sum.openCount ?? 0, estimate: true } : null,
      clicks: clicks ? { unique: clicks._count._all, total: clicks._sum.clickCount ?? 0, links: links.map((l) => ({ url: l.url, clicks: l.clicks })) } : null,
      byProvider: PROVIDERS.map((provider) => {
        const of = (d: string): number => providers.find((g) => g.provider === provider && g.delivery === d)?._count._all ?? 0;
        const sent = providers.filter((g) => g.provider === provider).reduce((n, g) => n + g._count._all, 0);
        return {
          provider,
          sent,
          delivered: of('delivered'),
          deferred: of('deferred'),
          bounced: of('bounced'),
          complained: providerComplaints.find((g) => g.provider === provider)?._count._all ?? 0,
        };
      }),
    };
  }

  async recipients(actor: Actor, id: string, query: RecipientListQueryDto): Promise<RecipientListDto> {
    const row = await this.find(actor, id);
    const p = paging(query);
    const filter: Prisma.CampaignMessageWhereInput = (() => {
      switch (query.status) {
        case undefined:
          return {};
        case 'delivered':
        case 'deferred':
        case 'bounced':
          return { delivery: query.status };
        case 'complained':
          return { complainedAt: { not: null } };
        case 'unsubscribed':
          return { unsubscribedAt: { not: null } };
        default:
          return { status: query.status };
      }
    })();
    const where: Prisma.CampaignMessageWhereInput = { campaignId: row.id, ...filter, ...(p.q ? { email: { contains: p.q.toLowerCase() } } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.campaignMessage.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: p.skip, take: p.take }),
      this.prisma.campaignMessage.count({ where }),
    ]);
    return pageOf(
      rows.map((m) => ({
        id: m.id,
        email: m.email,
        provider: m.provider,
        status: m.status,
        delivery: m.delivery,
        bounceType: m.bounceType,
        detail: m.detail,
        sentAt: m.sentAt,
        deliveredAt: m.deliveredAt,
        complainedAt: m.complainedAt,
        unsubscribedAt: m.unsubscribedAt,
      })),
      total,
      p,
    );
  }
}

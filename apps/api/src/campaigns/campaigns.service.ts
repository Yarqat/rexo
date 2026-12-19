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
import { type AbColumns, AbTestService } from './ab-test.service';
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
import { designUpdate, storedDesign } from './design';
import { storedVariants, trackingProblem, variantLetter } from './lib/abtest';
import { normalizeEmail, PROVIDERS } from './lib/addresses';
import { mergeTags, renderFor } from './lib/render';
import { SmtpError } from './lib/smtp';
import { CampaignEngine, sendingAllowed } from './engine.service';
import { CampaignMailer } from './mailer.service';
import { REQUIRED_DNS } from './sending-domains.service';
import { describeLocal, isLocalDateTime, localDeliveryWindow, zonedToUtc } from './lib/schedule';
import { orgFilter, scoped } from './scope';
import { CampaignAudienceService } from './sending/audience.service';
import { ResendService } from './sending/resend.service';
import type { AudienceSummaryDto, CampaignSendingDto } from './sending/sending.dto';
import { CampaignSettingsService } from './sending/settings.service';
import { CampaignsSupport } from './support.service';

type Row = Campaign & { list: CampaignList; sendingDomain: CampaignSendingDomain };

function summaryOf(value: Prisma.JsonValue): AudienceSummaryDto | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as { matched?: unknown }).matched !== 'number') return null;
  const v = value as { matched: number; excluded?: number; capped?: number };
  return { matched: v.matched, excluded: v.excluded ?? 0, capped: v.capped ?? 0 };
}

const KNOWN_TAGS = new Set(['email', 'name', 'first_name', 'unsubscribe_url', 'postal_address', 'list_name', 'web_version_url']);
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
    private readonly abTests: AbTestService,
    private readonly sending: CampaignSettingsService,
    private readonly audience: CampaignAudienceService,
    private readonly resends: ResendService,
  ) {}

  /** The sending settings part of a campaign's answer (sending/). */
  private async sendingDto(row: Row): Promise<CampaignSendingDto> {
    const [targets, resend, parent] = await Promise.all([
      this.audience.views(row.id),
      this.resends.dto(row),
      row.resendOfId ? this.prisma.campaign.findUnique({ where: { id: row.resendOfId }, select: { id: true, name: true } }) : null,
    ]);
    return {
      ...this.sending.sendingDto(row),
      includeTargets: targets.include,
      excludeTargets: targets.exclude,
      resend,
      resendOf: parent,
      audience: summaryOf(row.audienceSummary),
    };
  }

  private async toDto(row: Row): Promise<CampaignDto> {
    const sent = row.status === 'draft' ? 0 : await this.prisma.campaignMessage.count({ where: { campaignId: row.id, status: 'sent' } });
    return {
      ...(await this.sendingDto(row)),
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
      design: storedDesign(row.design),
      status: row.status,
      scheduledAt: row.scheduledAt,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      pausedReason: row.pausedReason,
      waitingReason: row.waitingReason,
      trackOpens: row.trackOpens,
      trackClicks: row.trackClicks,
      skipRisky: row.skipRisky,
      webVersionLink: row.webVersionLink,
      totalRecipients: row.totalRecipients,
      sent,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      segmentId: row.segmentId,
      segmentName: await this.segmentNameOf(row),
      abTest: this.abTests.dto(row),
    };
  }

  /** The live name before sending starts; the name kept at the start afterwards. */
  private async segmentNameOf(row: Campaign): Promise<string | null> {
    if (row.status !== 'draft' && row.status !== 'scheduled' && row.segmentName) return row.segmentName;
    if (!row.segmentId) return row.segmentName || null;
    const segment = await this.prisma.campaignSegment.findUnique({ where: { id: row.segmentId }, select: { name: true } });
    return segment?.name ?? (row.segmentName || null);
  }

  /** A segment for a campaign must be on the campaign's list. */
  private async checkSegment(segmentId: string | null | undefined, listId: string): Promise<void> {
    if (!segmentId) return;
    const segment = await this.prisma.campaignSegment.findFirst({ where: { id: segmentId, listId }, select: { id: true } });
    if (!segment) throw validationFailed({ segmentId: 'Choose a segment of the campaign’s list, or everyone on it.' });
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
    // The organisation's defaults (Campaigns -> Settings) fill in what was not sent.
    const org = await this.sending.of(list.organizationId);
    const replyTo = this.checkReplyTo(dto.replyTo) ?? org.replyTo;
    const fromLocalPart = dto.fromLocalPart ?? (org.fromLocalPart || list.fromLocalPart);
    const tracking = { trackClicks: dto.trackClicks ?? org.trackClicks, trackOpens: dto.trackOpens ?? org.trackOpens };
    const sendingColumns = this.sending.createColumns(dto, org);
    const include = await this.audience.check(list.organizationId, 'includeTargets', dto.includeTargets);
    const exclude = await this.audience.check(list.organizationId, 'excludeTargets', dto.excludeTargets);
    await this.checkSegment(dto.segmentId, list.id);
    const ab = dto.abTest ? this.abTests.settings(dto.abTest, tracking) : null;
    const conflicts = this.sending.conflicts({ ...sendingColumns, ...tracking, abEnabled: Boolean(ab), resendOfId: null });
    if (Object.keys(conflicts).length > 0) throw validationFailed(conflicts);
    // A design sent with the campaign wins; otherwise a designed template's design is copied, unless HTML was sent instead.
    const designed =
      dto.design !== undefined ? designUpdate(dto.design) : dto.html === undefined && template?.design ? designUpdate(storedDesign(template.design)) : {};
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.campaign.create({
        data: {
          ...(dto.segmentId ? { segmentId: dto.segmentId } : {}),
          ...(ab ?? {}),
          organizationId: list.organizationId,
          listId: list.id,
          sendingDomainId: domain.id,
          name: dto.name.trim(),
          subject: ab?.subject ?? dto.subject ?? template?.subject ?? '',
          fromName: dto.fromName?.trim() ?? (list.fromName || org.fromName),
          fromLocalPart,
          replyTo,
          html: dto.html ?? template?.html ?? '',
          text: dto.text ?? template?.text ?? '',
          ...designed,
          ...tracking,
          ...sendingColumns,
          skipRisky: dto.skipRisky ?? false,
          webVersionLink: dto.webVersionLink ?? true,
          createdBy: actor.email,
        },
        include: { list: true, sendingDomain: true },
      });
      await this.audience.save(tx, created, include, exclude);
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
    const segmentPatch = await this.segmentPatch(row, dto);
    const abPatch = this.abPatch(row, dto);
    const sendingPatch = this.sending.patchColumns(row, dto);
    const include = await this.audience.check(row.organizationId, 'includeTargets', dto.includeTargets);
    const exclude = await this.audience.check(row.organizationId, 'excludeTargets', dto.excludeTargets);
    const conflicts = this.sending.conflicts({
      ...row,
      ...sendingPatch,
      abEnabled: abPatch.abEnabled ?? row.abEnabled,
      trackOpens: dto.trackOpens ?? row.trackOpens,
    });
    if (Object.keys(conflicts).length > 0) throw validationFailed(conflicts);
    if (include !== undefined || exclude !== undefined) await this.audience.save(this.prisma, row, include, exclude);
    const updated = await this.prisma.campaign.update({
      where: { id: row.id },
      data: {
        ...segmentPatch,
        ...abPatch,
        ...sendingPatch,
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.listId !== undefined ? { listId: dto.listId } : {}),
        ...(dto.sendingDomainId !== undefined ? { sendingDomainId: dto.sendingDomainId } : {}),
        ...(dto.subject !== undefined && abPatch.subject === undefined ? { subject: dto.subject } : {}),
        ...(dto.fromName !== undefined ? { fromName: dto.fromName.trim() } : {}),
        ...(dto.fromLocalPart !== undefined ? { fromLocalPart: dto.fromLocalPart } : {}),
        ...(replyTo !== undefined ? { replyTo } : {}),
        ...(dto.html !== undefined ? { html: dto.html } : {}),
        ...(dto.text !== undefined ? { text: dto.text } : {}),
        ...(dto.trackOpens !== undefined ? { trackOpens: dto.trackOpens } : {}),
        ...(dto.trackClicks !== undefined ? { trackClicks: dto.trackClicks } : {}),
        ...(dto.skipRisky !== undefined ? { skipRisky: dto.skipRisky } : {}),
        ...(dto.webVersionLink !== undefined ? { webVersionLink: dto.webVersionLink } : {}),
        // Last: a design replaces any HTML sent with it.
        ...designUpdate(dto.design),
      },
      include: { list: true, sendingDomain: true },
    });
    await this.audit.record({ action: 'campaigns.campaign.update', actor, targetType: 'campaign', targetId: row.id, target: updated.name, organizationId: row.organizationId }, ctx);
    return this.toDto(updated);
  }

  /** The segment after an update: checked against the (new) list; a list change drops a segment of the old list. */
  private async segmentPatch(row: Row, dto: UpdateCampaignDto): Promise<{ segmentId?: string | null; segmentName?: string }> {
    const listId = dto.listId ?? row.listId;
    if (dto.segmentId !== undefined) {
      await this.checkSegment(dto.segmentId, listId);
      return { segmentId: dto.segmentId, segmentName: '' };
    }
    if (row.segmentId && listId !== row.listId) return { segmentId: null, segmentName: '' };
    return {};
  }

  /** Test settings after an update. Turning tracking off under a test that needs it is refused. */
  private abPatch(row: Row, dto: UpdateCampaignDto): Partial<AbColumns> {
    const effective = { trackClicks: dto.trackClicks ?? row.trackClicks, trackOpens: dto.trackOpens ?? row.trackOpens };
    if (dto.abTest !== undefined) return this.abTests.settings(dto.abTest, effective);
    if (!row.abEnabled) return {};
    const problem = trackingProblem(row.abWinnerBy, effective.trackClicks, effective.trackOpens);
    if (problem) throw validationFailed({ abTest: problem });
    if (dto.subject === undefined) return {};
    // Without new test settings, a new subject is subject A.
    const variants = storedVariants(row.abVariants);
    if (variants[0]) variants[0] = { ...variants[0], subject: dto.subject };
    return { abVariants: variants as unknown as Prisma.InputJsonValue, subject: dto.subject };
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
    // As sent: preview text, footer text, UTM tags and the organisation's postal address when the list has none.
    const prepared = await this.sending.prepared(row);
    const content = renderFor(
      { subject: row.subject, html: prepared.html, text: prepared.text },
      {
        email: subscriber?.email ?? `someone@${row.sendingDomain.name}`,
        name: subscriber?.name ?? 'Alex Example',
        fields,
        unsubscribeUrl: this.support.publicLink('unsubscribe/test'),
        postalAddress: prepared.list.postalAddress,
        listName: row.list.name,
        webVersionUrl: this.support.publicLink('v/test'),
      },
      { webVersionLine: row.webVersionLink },
    );
    const seenFields = new Set<string>();
    const sample = await this.prisma.campaignSubscriber.findMany({ where: { listId: row.listId }, select: { fields: true }, take: 200 });
    for (const s of sample) for (const key of Object.keys((s.fields ?? {}) as object)) seenFields.add(key.toLowerCase());
    const unknownTags = [...new Set([...mergeTags(row.subject), ...mergeTags(row.html), ...mergeTags(row.text), ...mergeTags(row.preheader)])].filter(
      (tag) => !KNOWN_TAGS.has(tag) && !seenFields.has(tag.replace(/^fields\./, '')),
    );
    return { ...content, unknownTags, recipients: await this.engine.eligibleCount(row) };
  }

  /** Problems that stop a campaign from being sent, in plain words. */
  private async preflight(row: Row): Promise<void> {
    const problems: string[] = [];
    if (!row.subject.trim()) problems.push('Add a subject.');
    if (!row.html.trim() && !row.text.trim()) problems.push('Write the message.');
    const org = await this.sending.of(row.organizationId);
    if (!this.sending.postalAddress(row.list, org)) {
      problems.push(`Add a postal address to the list "${row.list.name}" or as the organisation's default under Campaigns → Settings. It appears in every message, as anti-spam laws require.`);
    }
    problems.push(...this.abTests.problems(row));
    problems.push(...Object.values(this.sending.conflicts(row)));
    if (row.localDelivery && !isLocalDateTime(row.sendAtLocal)) problems.push("Choose the date and time to deliver in each person's time zone.");
    const records = Array.isArray(row.sendingDomain.dnsRecords) ? (row.sendingDomain.dnsRecords as unknown as DnsRecordResult[]) : [];
    const failing = REQUIRED_DNS.filter((type) => records.find((r) => r.type === type)?.status !== 'ok');
    if (!row.sendingDomain.verifiedAt || failing.length > 0) {
      problems.push(`${row.sendingDomain.name} is not ready to send: check its DNS records (${(failing.length ? failing : REQUIRED_DNS).join(', ')}) on the sending domain's page.`);
    } else if (!(await sendingAllowed(this.prisma, row.sendingDomain.id))) {
      problems.push(`${row.sendingDomain.name} cannot send while its domain or organisation is suspended, or while its domain is not verified.`);
    }
    if (problems.length > 0) throw unprocessable('campaign_not_ready', problems.join(' '));
    const audience = await this.audience.count(row);
    if (audience.total === 0) {
      const segment = row.segmentId ? await this.segmentNameOf(row) : null;
      const more = await this.prisma.campaignAudience.count({ where: { campaignId: row.id, mode: 'include' } });
      throw unprocessable(
        'no_recipients',
        audience.matched > 0
          ? `Nobody can receive this campaign: all ${audience.matched} people on its lists are left out by the exclusions or the frequency cap.`
          : more > 0
            ? 'Nobody on the chosen lists and segments can receive this campaign: none of them has subscribed addresses that are not suppressed.'
            : segment
              ? `Nobody in the segment "${segment}" of "${row.list.name}" can receive this campaign: nobody subscribed and not suppressed matches it.`
              : `Nobody on "${row.list.name}" can receive this campaign: the list has no subscribed addresses that are not suppressed.`,
      );
    }
  }

  /**
   * When a schedule request starts the campaign, and what to store: now, a
   * moment (`at`), or a wall-clock time in a zone, possibly in each
   * person's own zone (then it starts where the day reaches that time first).
   */
  private when(row: Row, dto: ScheduleCampaignDto): { at: Date; data: Prisma.CampaignUpdateInput; label: string } {
    const now = Date.now();
    if (dto.localTime) {
      const timeZone = dto.timeZone !== undefined ? this.sending.zone(dto.timeZone) : row.timeZone;
      if (!isLocalDateTime(dto.localTime)) throw validationFailed({ localTime: 'Choose a date and time that exists.' });
      const localDelivery = dto.localDelivery ?? false;
      if (localDelivery && row.abEnabled) throw validationFailed({ localDelivery: this.sending.conflicts({ ...row, localDelivery: true }).localDelivery ?? '' });
      const exact = zonedToUtc(dto.localTime, timeZone);
      const window = localDelivery ? localDeliveryWindow(dto.localTime) : null;
      // In each person's zone, a time already past for some is fine: they get it at once.
      const check = window ? window.last : exact;
      if (check.getTime() < now - 60_000) throw validationFailed({ localTime: 'Choose a time in the future, or send now.' });
      if (check.getTime() > now + 366 * 24 * 3600 * 1000) throw validationFailed({ localTime: 'Choose a time within the next year.' });
      const at = window ? new Date(Math.max(window.first.getTime(), now)) : exact;
      const label = localDelivery ? `${dto.localTime.replace('T', ' ')} in each person's time zone` : describeLocal(exact, timeZone);
      return { at, data: { timeZone, localDelivery, sendAtLocal: dto.localTime }, label };
    }
    const at = dto.at ? new Date(dto.at) : new Date(now);
    if (dto.at) {
      if (at.getTime() < now - 60_000) throw validationFailed({ at: 'Choose a time in the future, or leave it empty to send now.' });
      if (at.getTime() > now + 366 * 24 * 3600 * 1000) throw validationFailed({ at: 'Choose a time within the next year.' });
    }
    return { at, data: { localDelivery: false, sendAtLocal: '' }, label: dto.at ? at.toISOString() : 'now' };
  }

  async schedule(actor: Actor, id: string, dto: ScheduleCampaignDto, ctx: RequestContext): Promise<CampaignDto> {
    const row = await this.find(actor, id);
    if (!EDITABLE.includes(row.status)) throw conflict('campaign_not_editable', 'This campaign has already started, finished or been cancelled.');
    const { at, data, label } = this.when(row, dto);
    // Checked with the schedule settings as they are about to be stored.
    await this.preflight({ ...row, ...(data as Partial<Row>) });
    await this.prisma.campaign.update({ where: { id: row.id }, data: { ...data, status: 'scheduled', scheduledAt: at } });
    await this.audit.record(
      { action: 'campaigns.campaign.schedule', actor, targetType: 'campaign', targetId: row.id, target: row.name, organizationId: row.organizationId, details: { at: at.toISOString(), when: label } },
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
      data: { status: 'paused', pausedReason: `Paused by ${actor.email}.`, waitingReason: '', pausedAt: new Date() },
    });
    if (done.count === 0) throw conflict('campaign_not_sending', 'Only a campaign that is sending can be paused.');
    await this.audit.record({ action: 'campaigns.campaign.pause', actor, targetType: 'campaign', targetId: row.id, target: row.name, organizationId: row.organizationId }, ctx);
    await this.events.emitQuietly('campaign.paused', { id: row.id, name: row.name, automatic: false }, { organizationId: row.organizationId });
    return this.get(actor, id);
  }

  async resume(actor: Actor, id: string, ctx: RequestContext): Promise<CampaignDto> {
    const row = await this.find(actor, id);
    const done = await this.abTests.resume(row.id, new Date());
    if (done === 0) throw conflict('campaign_not_paused', 'Only a paused campaign can be resumed.');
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
      await tx.campaignMessage.updateMany({ where: { campaignId: row.id, status: { in: ['queued', 'held'] } }, data: { status: 'skipped', detail: 'The campaign was cancelled.' } });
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
    // A subject-line test sends one message per variant, labelled with its letter.
    const variants = row.abEnabled ? storedVariants(row.abVariants) : [];
    const versions = variants.length > 1 ? variants.map((_v, i) => ({ label: `[Test ${variantLetter(i)}]`, ...this.abTests.contentOf(row, variants, i) })) : [{ label: '[Test]', subject: row.subject, fromName: row.fromName }];
    const prepared = await this.sending.prepared(row);
    for (const [to, version] of addresses.flatMap(({ email }) => versions.map((v) => [email as string, v] as const))) {
      const content = renderFor(
        { subject: version.subject || '(no subject)', html: prepared.html, text: prepared.text },
        {
          email: to,
          name: '',
          fields: {},
          unsubscribeUrl: this.support.publicLink('unsubscribe/test'),
          postalAddress: prepared.list.postalAddress,
          listName: row.list.name,
          webVersionUrl: this.support.publicLink('v/test'),
        },
        { webVersionLine: row.webVersionLink },
      );
      try {
        await this.mailer.sendSingle(
          {
            from: { name: version.fromName, address: `${row.fromLocalPart}@${domain}` },
            to,
            replyTo: row.replyTo || undefined,
            subject: `${version.label} ${content.subject}`,
            html: content.html,
            text: content.text,
            messageId: this.mailer.messageId(crypto.randomUUID(), domain),
            headers: [['X-Rexo-Test', 'yes']],
          },
          this.mailer.systemBounceAddress(domain),
        );
        if (!result.sent.includes(to)) result.sent.push(to);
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
      segmentName: await this.segmentNameOf(row),
      abTest: await this.abTests.report(row),
    };
  }

  /** Picks the winning subject of an "I'll choose" test; the rest of the list gets it. */
  async chooseWinner(actor: Actor, id: string, variant: number, ctx: RequestContext): Promise<CampaignDto> {
    const row = await this.find(actor, id);
    if (await this.abTests.choose(actor, row, variant, ctx)) await this.engine.enqueue(row.id);
    return this.get(actor, id);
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
        variant: row.abEnabled && m.variant !== null && m.status !== 'held' ? variantLetter(m.variant) : null,
      })),
      total,
      p,
    );
  }
}

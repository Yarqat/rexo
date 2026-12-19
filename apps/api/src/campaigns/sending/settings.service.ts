import { Injectable } from '@nestjs/common';
import type { Campaign, CampaignList, CampaignOrgSettings, Prisma } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import type { Actor } from '../../auth/actor';
import type { RequestContext } from '../../auth/decorators';
import { validationFailed } from '../../common/errors';
import { PrismaService } from '../../infra/prisma.service';
import { normalizeEmail } from '../lib/addresses';
import { ownLink, prepareContent } from '../lib/prepare';
import { clock, isLocalDateTime, isTimeZone } from '../lib/schedule';
import { cleanDomains, utmValueProblem } from '../lib/utm';
import { resolveOrganization } from '../scope';
import { CampaignsSupport } from '../support.service';
import type { CampaignSendingDto, OrgSettingsDto, SendingInputDto, UpdateOrgSettingsDto, UtmInputDto } from './sending.dto';

type Db = PrismaService | Prisma.TransactionClient;

/** What a new organisation starts with, before anyone saves its settings. */
export function defaultOrgSettings(organizationId: string): CampaignOrgSettings {
  return {
    organizationId,
    fromName: '',
    fromLocalPart: '',
    replyTo: '',
    postalAddress: '',
    footerText: '',
    timeZone: 'UTC',
    frequencyCapHours: 0,
    quietHoursEnabled: false,
    quietStart: 21 * 60,
    quietEnd: 8 * 60,
    trackClicks: false,
    trackOpens: false,
    utmEnabled: false,
    utmSource: 'newsletter',
    utmMedium: 'email',
    utmCampaign: '',
    utmDomains: [],
    updatedBy: '',
    updatedAt: new Date(0),
  };
}

function minutesOf(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

/** The sending columns of a campaign (everything the sending settings may change). */
type SendingColumns = Pick<
  Campaign,
  | 'preheader'
  | 'footerText'
  | 'frequencyCapHours'
  | 'timeZone'
  | 'localDelivery'
  | 'sendAtLocal'
  | 'maxPerHour'
  | 'spreadHours'
  | 'utmEnabled'
  | 'utmSource'
  | 'utmMedium'
  | 'utmCampaign'
  | 'utmDomains'
  | 'resendEnabled'
  | 'resendAfterDays'
  | 'resendSubject'
>;

/**
 * Organisation defaults for campaigns (Campaigns -> Settings) and the
 * sending settings stored on each campaign: checking them, copying the
 * defaults into a new campaign, and preparing the content to send.
 */
@Injectable()
export class CampaignSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly support: CampaignsSupport,
  ) {}

  // --- organisation defaults --------------------------------------------------------

  async of(organizationId: string, db: Db = this.prisma): Promise<CampaignOrgSettings> {
    return (await db.campaignOrgSettings.findUnique({ where: { organizationId } })) ?? defaultOrgSettings(organizationId);
  }

  private orgDto(row: CampaignOrgSettings, canEdit: boolean, saved: boolean): OrgSettingsDto {
    return {
      organizationId: row.organizationId,
      fromName: row.fromName,
      fromLocalPart: row.fromLocalPart,
      replyTo: row.replyTo,
      postalAddress: row.postalAddress,
      footerText: row.footerText,
      timeZone: row.timeZone,
      frequencyCapHours: row.frequencyCapHours,
      quietHoursEnabled: row.quietHoursEnabled,
      quietStart: clock(row.quietStart),
      quietEnd: clock(row.quietEnd),
      trackClicks: row.trackClicks,
      trackOpens: row.trackOpens,
      utm: { enabled: row.utmEnabled, source: row.utmSource, medium: row.utmMedium, campaign: row.utmCampaign, domains: row.utmDomains },
      canEdit,
      updatedBy: row.updatedBy,
      updatedAt: saved ? row.updatedAt : null,
    };
  }

  private canEdit(actor: Actor, organizationId: string): boolean {
    return actor.isOwner || actor.orgIds.includes(organizationId);
  }

  /** Readable by everyone with campaign access to the organisation. */
  async get(actor: Actor, organizationId?: string): Promise<OrgSettingsDto> {
    const orgId = await resolveOrganization(this.prisma, actor, organizationId, 'use');
    const row = await this.prisma.campaignOrgSettings.findUnique({ where: { organizationId: orgId } });
    return this.orgDto(row ?? defaultOrgSettings(orgId), this.canEdit(actor, orgId), Boolean(row));
  }

  /** Owner and organisation administrators only (the 'manage' reach). */
  async update(actor: Actor, dto: UpdateOrgSettingsDto, ctx: RequestContext): Promise<OrgSettingsDto> {
    const orgId = await resolveOrganization(this.prisma, actor, dto.organizationId, 'manage');
    const current = await this.of(orgId);
    const data: Partial<CampaignOrgSettings> = {};
    if (dto.fromName !== undefined) data.fromName = dto.fromName.trim();
    if (dto.fromLocalPart !== undefined) data.fromLocalPart = dto.fromLocalPart;
    if (dto.replyTo !== undefined) data.replyTo = this.replyTo(dto.replyTo);
    if (dto.postalAddress !== undefined) data.postalAddress = dto.postalAddress.trim();
    if (dto.footerText !== undefined) data.footerText = dto.footerText.trim();
    if (dto.timeZone !== undefined) data.timeZone = this.zone(dto.timeZone);
    if (dto.frequencyCapHours !== undefined) data.frequencyCapHours = dto.frequencyCapHours;
    if (dto.quietHoursEnabled !== undefined) data.quietHoursEnabled = dto.quietHoursEnabled;
    if (dto.quietStart !== undefined) data.quietStart = minutesOf(dto.quietStart);
    if (dto.quietEnd !== undefined) data.quietEnd = minutesOf(dto.quietEnd);
    if (dto.trackClicks !== undefined) data.trackClicks = dto.trackClicks;
    if (dto.trackOpens !== undefined) data.trackOpens = dto.trackOpens;
    if (dto.utm) Object.assign(data, this.utm(dto.utm, { utmSource: current.utmSource, utmMedium: current.utmMedium, utmCampaign: current.utmCampaign, utmDomains: current.utmDomains }));
    const start = data.quietStart ?? current.quietStart;
    const end = data.quietEnd ?? current.quietEnd;
    if ((data.quietHoursEnabled ?? current.quietHoursEnabled) && start === end) {
      throw validationFailed({ quietEnd: 'Quiet hours need different start and end times.' });
    }
    const values = { ...data, updatedBy: actor.email };
    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.campaignOrgSettings.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, ...values }, update: values });
      await this.audit.record(
        { action: 'campaigns.settings.update', actor, targetType: 'organization', targetId: orgId, target: 'campaign settings', organizationId: orgId, details: { changed: Object.keys(data) } },
        ctx,
        tx,
      );
      return saved;
    });
    return this.orgDto(row, true, true);
  }

  // --- checks shared by both ---------------------------------------------------------

  zone(value: string, field = 'timeZone'): string {
    if (!isTimeZone(value)) throw validationFailed({ [field]: 'Choose a time zone from the list, such as Europe/Berlin or America/New_York.' });
    return value;
  }

  private replyTo(value: string): string {
    if (!value.trim()) return '';
    const email = normalizeEmail(value);
    if (!email) throw validationFailed({ replyTo: 'Enter a valid email address for replies, or leave it empty.' });
    return email;
  }

  private utm(input: UtmInputDto, current: Pick<Campaign, 'utmSource' | 'utmMedium' | 'utmCampaign' | 'utmDomains'>): Pick<Campaign, 'utmEnabled' | 'utmSource' | 'utmMedium' | 'utmCampaign' | 'utmDomains'> {
    const source = (input.source ?? current.utmSource).trim();
    const medium = (input.medium ?? current.utmMedium).trim();
    const campaign = (input.campaign ?? current.utmCampaign).trim();
    for (const [field, value] of [['utm', source], ['utm', medium], ['utm', campaign]] as const) {
      const problem = utmValueProblem(value);
      if (problem) throw validationFailed({ [field]: `UTM tags: ${problem}` });
    }
    if (input.enabled && (!source || !medium)) throw validationFailed({ utm: 'Fill in the source and the medium, such as newsletter and email.' });
    const domains = cleanDomains(input.domains ?? current.utmDomains);
    if (!domains.ok) throw validationFailed({ utm: domains.message });
    return { utmEnabled: input.enabled, utmSource: source, utmMedium: medium, utmCampaign: campaign, utmDomains: domains.value };
  }

  // --- on a campaign ----------------------------------------------------------------

  /** Columns for a new campaign: what was sent, or else the organisation's defaults. */
  createColumns(dto: SendingInputDto, org: CampaignOrgSettings): SendingColumns {
    const base: SendingColumns = {
      preheader: '',
      footerText: org.footerText,
      frequencyCapHours: org.frequencyCapHours,
      timeZone: org.timeZone,
      localDelivery: false,
      sendAtLocal: '',
      maxPerHour: null,
      spreadHours: null,
      utmEnabled: org.utmEnabled,
      utmSource: org.utmSource,
      utmMedium: org.utmMedium,
      utmCampaign: org.utmCampaign,
      utmDomains: org.utmDomains,
      resendEnabled: false,
      resendAfterDays: 3,
      resendSubject: '',
    };
    return { ...base, ...this.patchColumns(base, dto) };
  }

  /** The columns a change sets. Throws a field error for anything that does not check out. */
  patchColumns(row: SendingColumns, dto: SendingInputDto): Partial<SendingColumns> {
    const out: Partial<SendingColumns> = {};
    if (dto.preheader !== undefined) out.preheader = dto.preheader.replace(/\s+/g, ' ').trim();
    if (dto.footerText !== undefined) out.footerText = dto.footerText.trim();
    if (dto.frequencyCapHours !== undefined) out.frequencyCapHours = dto.frequencyCapHours;
    if (dto.timeZone !== undefined) out.timeZone = this.zone(dto.timeZone);
    if (dto.localDelivery !== undefined) out.localDelivery = dto.localDelivery;
    if (dto.sendAtLocal !== undefined) {
      if (dto.sendAtLocal && !isLocalDateTime(dto.sendAtLocal)) throw validationFailed({ sendAtLocal: 'Choose a date and time that exists.' });
      out.sendAtLocal = dto.sendAtLocal;
    }
    if (dto.maxPerHour !== undefined) out.maxPerHour = dto.maxPerHour;
    if (dto.spreadHours !== undefined) out.spreadHours = dto.spreadHours;
    const perHour = out.maxPerHour !== undefined ? out.maxPerHour : row.maxPerHour;
    const spread = out.spreadHours !== undefined ? out.spreadHours : row.spreadHours;
    if (perHour !== null && spread !== null) {
      // Setting one of the two speeds replaces the other.
      if (dto.maxPerHour !== undefined && dto.maxPerHour !== null && dto.spreadHours === undefined) out.spreadHours = null;
      else if (dto.spreadHours !== undefined && dto.spreadHours !== null && dto.maxPerHour === undefined) out.maxPerHour = null;
      else throw validationFailed({ maxPerHour: 'Choose a number of messages an hour, or spreading over a number of hours, not both.' });
    }
    if (dto.utm) Object.assign(out, this.utm(dto.utm, row));
    if (dto.resend) {
      out.resendEnabled = dto.resend.enabled;
      if (dto.resend.afterDays !== undefined) out.resendAfterDays = dto.resend.afterDays;
      if (dto.resend.subject !== undefined) out.resendSubject = dto.resend.subject.trim();
    }
    return out;
  }

  /**
   * Combinations that cannot work, in plain words. Checked when saving (as
   * field errors) and again before sending.
   */
  conflicts(c: Pick<Campaign, 'abEnabled' | 'localDelivery' | 'sendAtLocal' | 'resendEnabled' | 'trackOpens' | 'resendOfId'>): Record<string, string> {
    const out: Record<string, string> = {};
    if (c.abEnabled && c.localDelivery) {
      out.localDelivery =
        "A subject-line test cannot be combined with delivering in each person's time zone: the test group would be spread over a whole day, so the winner could not be picked fairly. Turn one of them off.";
    }
    if (c.resendEnabled && !c.trackOpens) {
      out.resend = 'Resending to people who did not open needs open estimates. Turn on "Estimate opens" under Tracking, or turn the resend off.';
    }
    if (c.resendEnabled && c.resendOfId) out.resend = 'A resend cannot be resent again.';
    return out;
  }

  sendingDto(row: Campaign): Omit<CampaignSendingDto, 'includeTargets' | 'excludeTargets' | 'resend' | 'resendOf' | 'audience'> {
    return {
      preheader: row.preheader,
      footerText: row.footerText,
      frequencyCapHours: row.frequencyCapHours,
      timeZone: row.timeZone,
      localDelivery: row.localDelivery,
      sendAtLocal: row.sendAtLocal,
      maxPerHour: row.maxPerHour,
      spreadHours: row.spreadHours,
      utm: { enabled: row.utmEnabled, source: row.utmSource, medium: row.utmMedium, campaign: row.utmCampaign, domains: row.utmDomains },
    };
  }

  // --- content ------------------------------------------------------------------------

  /** The postal address messages carry: the list's, or else the organisation's default. */
  postalAddress(list: Pick<CampaignList, 'postalAddress'>, org: Pick<CampaignOrgSettings, 'postalAddress'>): string {
    return list.postalAddress.trim() || org.postalAddress.trim();
  }

  /** The campaign as it is sent: prepared content (lib/prepare.ts) and the effective postal address. */
  prepare<T extends Campaign & { list: CampaignList }>(campaign: T, org: Pick<CampaignOrgSettings, 'postalAddress'>): T {
    const content = prepareContent(campaign, ownLink(this.support.config.campaigns.publicUrl));
    return { ...campaign, html: content.html, text: content.text, list: { ...campaign.list, postalAddress: this.postalAddress(campaign.list, org) } };
  }

  async prepared<T extends Campaign & { list: CampaignList }>(campaign: T, db: Db = this.prisma): Promise<T> {
    return this.prepare(campaign, await this.of(campaign.organizationId, db));
  }
}

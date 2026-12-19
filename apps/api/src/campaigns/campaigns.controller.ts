import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import {
  AddressCheckDto,
  CampaignDto,
  CampaignListDto,
  CampaignListListDto,
  CampaignListQueryDto,
  CampaignPageDto,
  CheckAddressDto,
  CreateCampaignDto,
  CreateImportDto,
  CreateListDto,
  CreateSendingDomainDto,
  CreateSubscriberDto,
  CreateSuppressionDto,
  CreateTemplateDto,
  CreditsDto,
  HealthDto,
  HealthQueryDto,
  ImportDto,
  ImportPreviewDto,
  ImportRowsDto,
  ImportRowsResultDto,
  OrgListQueryDto,
  OrgQueryDto,
  PreviewCampaignDto,
  PreviewDto,
  RecipientListDto,
  RecipientListQueryDto,
  ReportDto,
  SaveVerificationDto,
  ScheduleCampaignDto,
  SendingDomainDto,
  SendingDomainListDto,
  SignupFormDto,
  StartWarmupDto,
  SubscriberDto,
  SubscriberListDto,
  SubscriberListQueryDto,
  SuppressionDto,
  SuppressionListDto,
  SuppressionListQueryDto,
  TemplateDto,
  TemplateListDto,
  TestSendDto,
  TestSendResultDto,
  UpdateCampaignDto,
  UpdateListDto,
  UpdateSendingDomainDto,
  UpdateSubscriberDto,
  UpdateTemplateDto,
  VerificationRunDto,
  VerificationRunListDto,
  VerificationSettingsDto,
} from './campaigns.dto';
import { CampaignsService } from './campaigns.service';
import { ListsService } from './lists.service';
import { SendingDomainsService } from './sending-domains.service';
import { TemplatesService } from './templates.service';
import { VerificationService } from './verification/verification.service';

// Campaigns are for the server owner, organisation administrators and the
// people they give campaign access to (campaign_manager, scoped to one
// organisation; see scope.ts). Domain administrators look after mailboxes on
// their domains only; bulk mail is an organisation-wide decision with
// organisation-wide consequences (shared reputation, suppression list), so it
// is not part of their role.
export const CAMPAIGN_ROLES = ['owner', 'org_admin', 'campaign_manager'] as const;
// What stays with the owner and organisation administrators: changing
// sending domains and their warm-up, and the address-verification account.
// The services check the same with the 'manage' reach.
export const CAMPAIGN_ADMIN_ROLES = ['owner', 'org_admin'] as const;

/** Subdomains campaigns are sent from, with their DNS checks and warm-up. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('sending-domains')
export class SendingDomainsController {
  constructor(private readonly service: SendingDomainsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: OrgListQueryDto): Promise<SendingDomainListDto> {
    return this.service.list(actor, query);
  }

  /**
   * Add a sending subdomain of a verified domain, e.g. news.example.org. A
   * DKIM key is made for it at once; publish the records shown, then check.
   */
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateSendingDomainDto, @ReqCtx() ctx: RequestContext): Promise<SendingDomainDto> {
    return this.service.create(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SendingDomainDto> {
    return this.service.get(actor, id);
  }

  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: UpdateSendingDomainDto, @ReqCtx() ctx: RequestContext): Promise<SendingDomainDto> {
    return this.service.update(actor, id, dto, ctx);
  }

  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.service.remove(actor, id, ctx);
    return OK;
  }

  /** Checks MX, SPF, DKIM, DMARC and PTR now. All five must pass before campaigns can use the domain. */
  @Post(':id/check')
  @HttpCode(200)
  check(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SendingDomainDto> {
    return this.service.checkDns(actor, id);
  }

  /** Starts a warm-up schedule. Refused with 422 `dns_not_ready` until DNS passes. */
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Post(':id/warmup')
  @HttpCode(200)
  startWarmup(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: StartWarmupDto, @ReqCtx() ctx: RequestContext): Promise<SendingDomainDto> {
    return this.service.startWarmup(actor, id, dto, ctx);
  }

  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Delete(':id/warmup')
  @HttpCode(200)
  stopWarmup(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<SendingDomainDto> {
    return this.service.stopWarmup(actor, id, ctx);
  }

  /** Sent, delivered, deferred, bounced and complained per day, overall and per provider. */
  @Get(':id/health')
  health(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: HealthQueryDto): Promise<HealthDto> {
    return this.service.health(actor, id, query.days ?? 30);
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-lists')
export class CampaignListsController {
  constructor(
    private readonly lists: ListsService,
    private readonly verification: VerificationService,
  ) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: OrgListQueryDto): Promise<CampaignListListDto> {
    return this.lists.listLists(actor, query);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateListDto, @ReqCtx() ctx: RequestContext): Promise<CampaignListDto> {
    return this.lists.createList(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<CampaignListDto> {
    return this.lists.getList(actor, id);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: UpdateListDto, @ReqCtx() ctx: RequestContext): Promise<CampaignListDto> {
    return this.lists.updateList(actor, id, dto, ctx);
  }

  /** 409 `list_in_use` while campaigns refer to the list. */
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.lists.removeList(actor, id, ctx);
    return OK;
  }

  /** The HTML sign-up form to paste into a website. Every sign-up is confirmed by email (double opt-in). */
  @Get(':id/form')
  form(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SignupFormDto> {
    return this.lists.signupForm(actor, id);
  }

  @Get(':id/subscribers')
  subscribers(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: SubscriberListQueryDto): Promise<SubscriberListDto> {
    return this.lists.listSubscribers(actor, id, query);
  }

  /**
   * Add one person who agreed to receive mail. `consentNote` records how;
   * `consentConfirmed` must be true. 409 `address_suppressed` for an address
   * on the organisation's suppression list.
   */
  @Post(':id/subscribers')
  addSubscriber(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: CreateSubscriberDto, @ReqCtx() ctx: RequestContext): Promise<SubscriberDto> {
    return this.lists.addSubscriber(actor, id, dto, ctx);
  }

  /** What an import of these rows would do, row by row. Nothing is saved. Up to 1000 rows per call. */
  @Post(':id/imports/preview')
  @HttpCode(200)
  previewImport(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: ImportRowsDto): Promise<ImportPreviewDto> {
    return this.lists.previewImport(actor, id, dto.rows);
  }

  /** Starts an import with the administrator's consent confirmation; send the rows to /campaign-imports/:id/rows. */
  @Post(':id/imports')
  createImport(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: CreateImportDto, @ReqCtx() ctx: RequestContext): Promise<ImportDto> {
    return this.lists.createImport(actor, id, dto, ctx);
  }

  /** Checks every subscribed address with the organisation's verification service, in the background. */
  @Post(':id/verify')
  verify(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<VerificationRunDto> {
    return this.verification.startRun(actor, id, ctx);
  }

  @Get(':id/verify')
  verifyRuns(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<VerificationRunListDto> {
    return this.verification.runs(actor, id);
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-imports')
export class CampaignImportsController {
  constructor(private readonly lists: ListsService) {}

  /** Adds up to 1000 rows to an import. Suppressed addresses and people already on the list are skipped. */
  @Post(':id/rows')
  @HttpCode(200)
  rows(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: ImportRowsDto): Promise<ImportRowsResultDto> {
    return this.lists.addImportRows(actor, id, dto.rows);
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-subscribers')
export class CampaignSubscribersController {
  constructor(private readonly lists: ListsService) {}

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SubscriberDto> {
    return this.lists.getSubscriber(actor, id);
  }

  /** Change the name or fields, or unsubscribe the person (`status: "unsubscribed"`, which also suppresses the address). */
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: UpdateSubscriberDto, @ReqCtx() ctx: RequestContext): Promise<SubscriberDto> {
    return this.lists.updateSubscriber(actor, id, dto, ctx);
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.lists.removeSubscriber(actor, id, ctx);
    return OK;
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-suppressions')
export class CampaignSuppressionsController {
  constructor(private readonly lists: ListsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: SuppressionListQueryDto): Promise<SuppressionListDto> {
    return this.lists.listSuppressions(actor, query);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateSuppressionDto, @ReqCtx() ctx: RequestContext): Promise<SuppressionDto> {
    return this.lists.addSuppression(actor, dto, ctx);
  }

  /** Only bounce and manual entries can be removed (409 `suppression_locked` otherwise). */
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.lists.removeSuppression(actor, id, ctx);
    return OK;
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-templates')
export class CampaignTemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: OrgListQueryDto): Promise<TemplateListDto> {
    return this.templates.list(actor, query);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateTemplateDto, @ReqCtx() ctx: RequestContext): Promise<TemplateDto> {
    return this.templates.create(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<TemplateDto> {
    return this.templates.get(actor, id);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: UpdateTemplateDto, @ReqCtx() ctx: RequestContext): Promise<TemplateDto> {
    return this.templates.update(actor, id, dto, ctx);
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.templates.remove(actor, id, ctx);
    return OK;
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: CampaignListQueryDto): Promise<CampaignPageDto> {
    return this.campaigns.list(actor, query);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateCampaignDto, @ReqCtx() ctx: RequestContext): Promise<CampaignDto> {
    return this.campaigns.create(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<CampaignDto> {
    return this.campaigns.get(actor, id);
  }

  /** Only drafts and scheduled campaigns can be changed. */
  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: UpdateCampaignDto, @ReqCtx() ctx: RequestContext): Promise<CampaignDto> {
    return this.campaigns.update(actor, id, dto, ctx);
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.campaigns.remove(actor, id, ctx);
    return OK;
  }

  /** The message as one subscriber (or an example person) would get it, and how many people it would go to. */
  @Post(':id/preview')
  @HttpCode(200)
  preview(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: PreviewCampaignDto): Promise<PreviewDto> {
    return this.campaigns.preview(actor, id, dto);
  }

  /** Sends the message to up to five addresses, marked as a test. */
  @Post(':id/test')
  @HttpCode(200)
  test(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: TestSendDto, @ReqCtx() ctx: RequestContext): Promise<TestSendResultDto> {
    return this.campaigns.testSend(actor, id, dto, ctx);
  }

  /** Send now (no `at`) or at a later time. 422 `campaign_not_ready` says what is missing. */
  @Post(':id/schedule')
  @HttpCode(200)
  schedule(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: ScheduleCampaignDto, @ReqCtx() ctx: RequestContext): Promise<CampaignDto> {
    return this.campaigns.schedule(actor, id, dto, ctx);
  }

  @Post(':id/pause')
  @HttpCode(200)
  pause(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<CampaignDto> {
    return this.campaigns.pause(actor, id, ctx);
  }

  @Post(':id/resume')
  @HttpCode(200)
  resume(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<CampaignDto> {
    return this.campaigns.resume(actor, id, ctx);
  }

  /** Stops a scheduled, sending or paused campaign for good; unsent messages are not sent. */
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<CampaignDto> {
    return this.campaigns.cancel(actor, id, ctx);
  }

  @Get(':id/report')
  report(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<ReportDto> {
    return this.campaigns.report(actor, id);
  }

  @Get(':id/recipients')
  recipients(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: RecipientListQueryDto): Promise<RecipientListDto> {
    return this.campaigns.recipients(actor, id, query);
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-verification')
export class CampaignVerificationController {
  constructor(private readonly verification: VerificationService) {}

  /** Which service is connected. The key itself is never returned. */
  @Get()
  get(@CurrentActor() actor: Actor, @Query() query: OrgQueryDto): Promise<VerificationSettingsDto> {
    return this.verification.settings(actor, query.organizationId);
  }

  /** Connects a service with the organisation's own API key. The key is checked with the provider first. */
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Post()
  @HttpCode(200)
  save(@CurrentActor() actor: Actor, @Body() dto: SaveVerificationDto, @ReqCtx() ctx: RequestContext): Promise<VerificationSettingsDto> {
    return this.verification.save(actor, dto, ctx);
  }

  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Delete()
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Query() query: OrgQueryDto, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.verification.remove(actor, query.organizationId, ctx);
    return OK;
  }

  /** Credits left at the provider, and what a check costs. */
  @Get('credits')
  credits(@CurrentActor() actor: Actor, @Query() query: OrgQueryDto): Promise<CreditsDto> {
    return this.verification.credits(actor, query.organizationId);
  }

  /** Checks one address now (one credit). Subscribers with this address get the result. */
  @Post('check')
  @HttpCode(200)
  check(@CurrentActor() actor: Actor, @Body() dto: CheckAddressDto): Promise<AddressCheckDto> {
    return this.verification.check(actor, dto);
  }
}

export const CAMPAIGN_CONTROLLERS = [
  SendingDomainsController,
  CampaignListsController,
  CampaignImportsController,
  CampaignSubscribersController,
  CampaignSuppressionsController,
  CampaignTemplatesController,
  CampaignsController,
  CampaignVerificationController,
];

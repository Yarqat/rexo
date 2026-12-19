import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../../auth/decorators';
import { notFound } from '../../common/errors';
import { IdPipe } from '../../common/id.pipe';
import { PrismaService } from '../../infra/prisma.service';
import { CAMPAIGN_ADMIN_ROLES, CAMPAIGN_ROLES } from '../campaigns.controller';
import { OrgQueryDto } from '../campaigns.dto';
import { scoped } from '../scope';
import { EstimateService } from './estimate.service';
import { PresendService } from './presend.service';
import { EstimateDto, EstimateInputDto, OrgSettingsDto, PresendDto, UpdateOrgSettingsDto } from './sending.dto';
import { CampaignSettingsService } from './settings.service';

/** Campaigns -> Settings: the organisation's defaults and sending rules. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-settings')
export class CampaignSettingsController {
  constructor(private readonly settings: CampaignSettingsService) {}

  /** Readable by everyone with campaign access; `canEdit` says whether the caller may change them. */
  @Get()
  get(@CurrentActor() actor: Actor, @Query() query: OrgQueryDto): Promise<OrgSettingsDto> {
    return this.settings.get(actor, query.organizationId);
  }

  /** Owner and organisation administrators only. Fields left out keep their value. */
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Patch()
  update(@CurrentActor() actor: Actor, @Body() dto: UpdateOrgSettingsDto, @ReqCtx() ctx: RequestContext): Promise<OrgSettingsDto> {
    return this.settings.update(actor, dto, ctx);
  }
}

/** The checks and estimate shown before a campaign is sent. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaigns')
export class CampaignSendingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly presend: PresendService,
    private readonly estimates: EstimateService,
  ) {}

  /**
   * Runs the pre-send check: blocks, warnings and notes per section, the
   * spam score from the server's Rspamd (status "unavailable" when it cannot
   * be asked), link checks and a summary for the final confirmation.
   */
  @Post(':id/checks')
  @HttpCode(200)
  checks(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<PresendDto> {
    return this.presend.run(actor, id);
  }

  /** Recipients after de-duplication, exclusions and the frequency cap, and the estimated finish. Body: unsaved changes to try. */
  @Post(':id/estimate')
  @HttpCode(200)
  async estimate(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: EstimateInputDto): Promise<EstimateDto> {
    const row = await this.prisma.campaign.findFirst({ where: scoped(actor, { id }), include: { sendingDomain: true } });
    if (!row) throw notFound('The campaign');
    return this.estimates.estimate(row, dto);
  }
}

export const SENDING_CONTROLLERS = [CampaignSettingsController, CampaignSendingController];

import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { ListQueryDto } from '../common/pagination.dto';
import {
  ActivityPageDto,
  ActivityQueryDto,
  CampaignAnalyticsDto,
  ClickMapDto,
  ExportQueryDto,
  OverviewDto,
  OverviewQueryDto,
  ProfileActivityPageDto,
  ProfileDto,
  SegmentFromReportDto,
} from './analytics.dto';
import { CampaignAnalyticsService } from './analytics.service';
import { CAMPAIGN_ROLES } from './campaigns.controller';
import { CampaignInsightsService } from './insights.service';
import { SegmentDto } from './segments.dto';

/** A campaign's report: who got it, who opened and clicked, and what came back. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaigns')
export class CampaignReportController {
  constructor(private readonly analytics: CampaignAnalyticsService) {}

  /**
   * Totals, activity per hour (first 48 hours) and per day, links, mail
   * apps and systems, and results per mailbox provider. Opens are always an
   * estimate; opens and clicks that look automatic are counted apart.
   */
  @Get(':id/analytics')
  report(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<CampaignAnalyticsDto> {
    return this.analytics.report(actor, id);
  }

  /** The message with each tracked link labelled with its share of clicks. */
  @Get(':id/click-map')
  clickMap(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<ClickMapDto> {
    return this.analytics.clickMap(actor, id);
  }

  /** Every recipient with what they did, filtered, searched and paged. */
  @Get(':id/activity')
  activity(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: ActivityQueryDto): Promise<ActivityPageDto> {
    return this.analytics.recipients(actor, id, query);
  }

  /** The same as CSV, streamed. Recorded in the audit log. */
  @ApiProduces('text/csv')
  @Get(':id/activity/export')
  async exportCsv(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Query() query: ExportQueryDto,
    @ReqCtx() ctx: RequestContext,
    @Res() res: Response,
  ): Promise<void> {
    await this.analytics.exportCsv(actor, id, query, res, ctx);
  }

  /** Saves a segment of the campaign's list from the report, such as everyone who did not open it. */
  @Post(':id/report-segments')
  segment(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: SegmentFromReportDto, @ReqCtx() ctx: RequestContext): Promise<SegmentDto> {
    return this.analytics.segmentFromReport(actor, id, dto, ctx);
  }
}

/** Across campaigns: the last 30 or 90 days. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-analytics')
export class CampaignOverviewController {
  constructor(private readonly insights: CampaignInsightsService) {}

  @Get()
  overview(@CurrentActor() actor: Actor, @Query() query: OverviewQueryDto): Promise<OverviewDto> {
    return this.insights.overview(actor, query);
  }
}

/** One person: consent, lists, segments and everything campaigns and workflows sent them. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-subscribers')
export class SubscriberProfileController {
  constructor(private readonly insights: CampaignInsightsService) {}

  @Get(':id/profile')
  profile(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<ProfileDto> {
    return this.insights.profile(actor, id);
  }

  /** Newest first. */
  @Get(':id/activity')
  activity(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: ListQueryDto): Promise<ProfileActivityPageDto> {
    return this.insights.profileActivity(actor, id, query);
  }
}

export const ANALYTICS_CONTROLLERS = [CampaignReportController, CampaignOverviewController, SubscriberProfileController];

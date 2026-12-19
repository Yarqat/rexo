import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import { ChooseWinnerDto } from './ab-test.dto';
import { CAMPAIGN_ROLES } from './campaigns.controller';
import { CampaignDto } from './campaigns.dto';
import { CampaignsService } from './campaigns.service';
import { CreateSegmentDto, ListFieldsDto, SegmentCountDto, SegmentDto, SegmentListDto, SegmentRuleDto, UpdateSegmentDto } from './segments.dto';
import { SegmentsService } from './segments.service';

/** Segments of a list: saved conditions that pick part of it. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-lists')
export class CampaignListSegmentsController {
  constructor(private readonly segments: SegmentsService) {}

  @Get(':id/segments')
  list(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SegmentListDto> {
    return this.segments.list(actor, id);
  }

  /** Conditions on the email address or domain, name, merge fields, date joined, how they joined, address check, and engagement. */
  @Post(':id/segments')
  create(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: CreateSegmentDto, @ReqCtx() ctx: RequestContext): Promise<SegmentDto> {
    return this.segments.create(actor, id, dto, ctx);
  }

  /** How many people match these conditions now. Nothing is saved. */
  @Post(':id/segments/count')
  @HttpCode(200)
  count(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: SegmentRuleDto): Promise<SegmentCountDto> {
    return this.segments.count(actor, id, dto);
  }

  /** Merge field names used on the list. */
  @Get(':id/fields')
  fields(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<ListFieldsDto> {
    return this.segments.fields(actor, id);
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-segments')
export class CampaignSegmentsController {
  constructor(private readonly segments: SegmentsService) {}

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SegmentDto> {
    return this.segments.get(actor, id);
  }

  @Patch(':id')
  update(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: UpdateSegmentDto, @ReqCtx() ctx: RequestContext): Promise<SegmentDto> {
    return this.segments.update(actor, id, dto, ctx);
  }

  /** 409 `segment_in_use` while a scheduled, sending or paused campaign uses it. */
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.segments.remove(actor, id, ctx);
    return OK;
  }
}

@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaigns')
export class CampaignAbTestController {
  constructor(private readonly campaigns: CampaignsService) {}

  /** Chooses the winning subject of an "I'll choose" test once the test group is sent; the rest of the list gets it. */
  @Post(':id/ab-winner')
  @HttpCode(200)
  chooseWinner(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: ChooseWinnerDto, @ReqCtx() ctx: RequestContext): Promise<CampaignDto> {
    return this.campaigns.chooseWinner(actor, id, dto.variant, ctx);
  }
}

export const SEGMENT_CONTROLLERS = [CampaignListSegmentsController, CampaignSegmentsController, CampaignAbTestController];

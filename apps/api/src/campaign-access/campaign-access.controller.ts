import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import {
  CampaignAccessQueryDto,
  CampaignPersonDto,
  CampaignPersonListDto,
  GrantCampaignAccessDto,
  RevokeCampaignAccessQueryDto,
  RevokedCampaignAccessDto,
} from './campaign-access.dto';
import { CampaignAccessService } from './campaign-access.service';

/**
 * People who may use campaigns, and nothing else, in an organisation.
 * Given and removed by the server owner and that organisation's
 * administrators; never by someone who only has campaign access.
 */
@ApiTags('campaigns')
@Roles('owner', 'org_admin')
@Controller('campaign-access')
export class CampaignAccessController {
  constructor(private readonly access: CampaignAccessService) {}

  /** One item per person and organisation. */
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: CampaignAccessQueryDto): Promise<CampaignPersonListDto> {
    return this.access.list(actor, query);
  }

  /**
   * Give campaign access to a mailbox user (they sign in with the mailbox's
   * address and password) or on a separate sign-in. 409 `already_has_access`
   * when they can already use campaigns there.
   */
  @Post()
  grant(@CurrentActor() actor: Actor, @Body() dto: GrantCampaignAccessDto, @ReqCtx() ctx: RequestContext): Promise<CampaignPersonDto> {
    return this.access.grant(actor, dto, ctx);
  }

  /** Remove campaign access. Their sessions end at once. */
  @Delete(':adminId')
  @HttpCode(200)
  revoke(
    @CurrentActor() actor: Actor,
    @Param('adminId', IdPipe) adminId: string,
    @Query() query: RevokeCampaignAccessQueryDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<RevokedCampaignAccessDto> {
    return this.access.revoke(actor, adminId, query, ctx);
  }
}

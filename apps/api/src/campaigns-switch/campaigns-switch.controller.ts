import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { PrismaService } from '../infra/prisma.service';
import { CampaignsSettingDto, SaveCampaignsSettingDto } from './campaigns-switch.dto';
import { type CampaignsState, CampaignsSwitch } from './campaigns-switch.service';

/**
 * Server settings: whether this server sends newsletters and marketing
 * email (the campaigns part of Rexo). Owner only. Every signed-in account
 * also sees the value as `campaignsEnabled` in GET /auth/me.
 */
@ApiTags('system')
@Controller('system/campaigns')
@Roles('owner')
export class CampaignsSwitchController {
  constructor(
    private readonly campaigns: CampaignsSwitch,
    private readonly prisma: PrismaService,
  ) {}

  private async dto(state: CampaignsState): Promise<CampaignsSettingDto> {
    const [lists, subscribers, campaigns, workflows, sendingDomains] = await Promise.all([
      this.prisma.campaignList.count(),
      this.prisma.campaignSubscriber.count(),
      this.prisma.campaign.count(),
      this.prisma.campaignWorkflow.count(),
      this.prisma.campaignSendingDomain.count(),
    ]);
    return { ...state, kept: { lists, subscribers, campaigns, workflows, sendingDomains } };
  }

  @Get()
  async get(): Promise<CampaignsSettingDto> {
    return this.dto(await this.campaigns.state(true));
  }

  /**
   * Turns marketing on or off. Off deletes nothing: campaign pages and
   * routes close (409 campaigns_off), sending, workflows, warm-up and
   * address checks stop, and campaign access cannot sign in. Unsubscribe
   * links and web versions of mail already sent keep working.
   */
  @Put()
  async save(@CurrentActor() actor: Actor, @Body() dto: SaveCampaignsSettingDto, @ReqCtx() ctx: RequestContext): Promise<CampaignsSettingDto> {
    return this.dto(await this.campaigns.set(actor, dto.enabled, ctx));
  }
}

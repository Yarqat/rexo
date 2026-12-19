import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles, SessionOnly } from '../auth/decorators';
import { CampaignsFeature } from '../campaigns-switch/campaigns-switch.guard';
import { IdPipe } from '../common/id.pipe';
import {
  AssignIpDto,
  AssignPoolDto,
  CampaignPoolDto,
  CreateIpDto,
  IpHealthDto,
  IpOptionsDto,
  IpPoolDto,
  NetworkApplyDto,
  NetworkOverviewDto,
  SavePoolDto,
  SendsFromDto,
  ServerIpDto,
  UpdateIpDto,
} from './network.dto';
import { NetworkService } from './network.service';

/**
 * multi-ip: the server's public addresses (Server -> IP addresses in the
 * admin panel). Owner only: an address's reputation is shared by every
 * organisation that sends from it.
 */
@ApiTags('network')
@Controller('network')
@Roles('owner')
export class NetworkController {
  constructor(private readonly network: NetworkService) {}

  /** Every address with its health, the addresses the host found, pools, assignments and the apply status. */
  @Get()
  overview(): Promise<NetworkOverviewDto> {
    return this.network.overview();
  }

  /** Addresses organisations and domains may send from. */
  @Get('options')
  options(): Promise<IpOptionsDto> {
    return this.network.options();
  }

  @Post('ips')
  createIp(@CurrentActor() actor: Actor, @Body() dto: CreateIpDto, @ReqCtx() ctx: RequestContext): Promise<ServerIpDto> {
    return this.network.createIp(actor, dto, ctx);
  }

  @Patch('ips/:id')
  updateIp(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: UpdateIpDto, @ReqCtx() ctx: RequestContext): Promise<ServerIpDto> {
    return this.network.updateIp(actor, id, dto, ctx);
  }

  @Delete('ips/:id')
  @HttpCode(204)
  deleteIp(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<void> {
    return this.network.deleteIp(actor, id, ctx);
  }

  /** Makes this address the server default: mail with no more specific choice leaves from it. */
  @Post('ips/:id/default')
  @HttpCode(200)
  setDefault(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<ServerIpDto> {
    return this.network.setDefault(actor, id, ctx);
  }

  /** Reverse DNS, HELO name, SPF and blocklists, checked now. At most once a minute per address. */
  @Post('ips/:id/check')
  @HttpCode(200)
  check(@Param('id', IdPipe) id: string): Promise<IpHealthDto> {
    return this.network.checkNow(id);
  }

  // IP pools exist for campaigns: closed (409 campaigns_off) while marketing is off.
  @Post('pools')
  @CampaignsFeature()
  createPool(@CurrentActor() actor: Actor, @Body() dto: SavePoolDto, @ReqCtx() ctx: RequestContext): Promise<IpPoolDto> {
    return this.network.createPool(actor, dto, ctx);
  }

  @Put('pools/:id')
  @CampaignsFeature()
  updatePool(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: SavePoolDto, @ReqCtx() ctx: RequestContext): Promise<IpPoolDto> {
    return this.network.updatePool(actor, id, dto, ctx);
  }

  @Delete('pools/:id')
  @HttpCode(204)
  @CampaignsFeature()
  deletePool(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<void> {
    return this.network.deletePool(actor, id, ctx);
  }

  @Get('domains/:id')
  domain(@Param('id', IdPipe) id: string): Promise<SendsFromDto> {
    return this.network.domainSendsFrom(id);
  }

  @Put('domains/:id')
  assignDomain(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: AssignIpDto, @ReqCtx() ctx: RequestContext): Promise<SendsFromDto> {
    return this.network.assignDomain(actor, id, dto.ipId, ctx);
  }

  @Get('organizations/:id')
  organization(@Param('id', IdPipe) id: string): Promise<SendsFromDto> {
    return this.network.organizationSendsFrom(id);
  }

  @Put('organizations/:id')
  assignOrganization(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: AssignIpDto, @ReqCtx() ctx: RequestContext): Promise<SendsFromDto> {
    return this.network.assignOrganization(actor, id, dto.ipId, ctx);
  }

  @Get('campaigns/:id')
  @CampaignsFeature()
  campaign(@Param('id', IdPipe) id: string): Promise<CampaignPoolDto> {
    return this.network.campaignPool(id);
  }

  @Put('campaigns/:id')
  @CampaignsFeature()
  assignCampaign(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: AssignPoolDto, @ReqCtx() ctx: RequestContext): Promise<CampaignPoolDto> {
    return this.network.assignCampaign(actor, id, dto.poolId, ctx);
  }

  /** How the last apply went, with the end of its log. */
  @Get('apply')
  applyStatus(): Promise<NetworkApplyDto> {
    return this.network.applyStatus();
  }

  /**
   * Asks the host to apply the settings: one Docker network per sending
   * address, Postfix's transports, and the mail ports per address. Postfix
   * restarts for a few seconds. Must be done from the admin panel.
   */
  @Post('apply')
  @SessionOnly()
  @HttpCode(202)
  apply(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<NetworkApplyDto> {
    return this.network.requestApply(actor, ctx);
  }

  /** Asks the host to look for its addresses again. */
  @Post('detect')
  @SessionOnly()
  @HttpCode(202)
  detect(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<NetworkApplyDto> {
    return this.network.requestDetect(actor, ctx);
  }
}

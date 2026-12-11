import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, Public, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { ApiError } from '../common/errors';
import { IdPipe } from '../common/id.pipe';
import { ListQueryDto, OK, OkDto } from '../common/pagination.dto';
import {
  DmarcReportListDto,
  DmarcSummaryDto,
  DomainRelayDto,
  MtaStsAllowQueryDto,
  MtaStsDto,
  MtaStsInputDto,
  QuarantineDetailDto,
  QuarantineItemDto,
  QuarantineLinkDto,
  QuarantineLinkResultDto,
  QuarantineListDto,
  QuarantineListQueryDto,
  QuarantinePolicyDto,
  QuarantinePolicyInputDto,
  RelayDto,
  RelayInputDto,
  RelayOverviewDto,
  RelayTestInputDto,
  RelayTestResultDto,
  ReportDaysQueryDto,
  TlsSummaryDto,
} from './mail-ops.dto';
import { MtaStsService } from './mta-sts.service';
import { QuarantineService } from './quarantine.service';
import { RelayService } from './relay.service';
import { ReportsService } from './reports.service';

/** The server-wide outbound relay (smarthost). Owner only: it carries every organisation's mail. */
@ApiTags('relay')
@Roles('owner')
@Controller('relay')
export class RelayController {
  constructor(private readonly relay: RelayService) {}

  /** The server-wide relay, every domain's own relay, and whether Postfix is using them. */
  @Get()
  overview(): Promise<RelayOverviewDto> {
    return this.relay.overview();
  }

  /**
   * Set the server-wide relay. Mail from every domain without a relay of its
   * own goes through it. A relay only changes how mail leaves the server;
   * receiving still needs port 25 open and the MX record pointing here.
   */
  @Put()
  put(@CurrentActor() actor: Actor, @Body() dto: RelayInputDto, @ReqCtx() ctx: RequestContext): Promise<RelayDto> {
    return this.relay.putServer(actor, dto, ctx);
  }

  /** Remove the server-wide relay: mail goes straight to the receiving servers again. */
  @Delete()
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.relay.removeServer(actor, ctx);
    return OK;
  }

  /** Connect to the saved relay now, sign in and send one test message. Always 200; read `ok`. */
  @Post('test')
  @HttpCode(200)
  test(@CurrentActor() actor: Actor, @Body() dto: RelayTestInputDto, @ReqCtx() ctx: RequestContext): Promise<RelayTestResultDto> {
    return this.relay.testServer(actor, dto, ctx);
  }
}

/** Everything mail-ops keeps per domain: relay, MTA-STS, reports and spam handling. */
@ApiTags('domains')
@Controller('domains/:id')
export class DomainMailOpsController {
  constructor(
    private readonly relay: RelayService,
    private readonly mtaSts: MtaStsService,
    private readonly reports: ReportsService,
    private readonly quarantine: QuarantineService,
  ) {}

  /** This domain's own relay, and the server-wide one it uses otherwise. */
  @Roles(...ALL_ROLES)
  @Get('relay')
  getRelay(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<DomainRelayDto> {
    return this.relay.getForDomain(actor, id);
  }

  /** Send this domain's mail through its own relay. */
  @Roles('owner', 'org_admin')
  @Put('relay')
  putRelay(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: RelayInputDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<RelayDto> {
    return this.relay.putForDomain(actor, id, dto, ctx);
  }

  @Roles('owner', 'org_admin')
  @Delete('relay')
  @HttpCode(200)
  async removeRelay(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.relay.removeForDomain(actor, id, ctx);
    return OK;
  }

  /** Try this domain's relay now with one test message. Always 200; read `ok`. */
  @Roles('owner', 'org_admin')
  @Post('relay/test')
  @HttpCode(200)
  testRelay(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: RelayTestInputDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<RelayTestResultDto> {
    return this.relay.testForDomain(actor, id, dto, ctx);
  }

  /** The MTA-STS policy, its DNS records and the TLS reporting record. */
  @Roles(...ALL_ROLES)
  @Get('mta-sts')
  getMtaSts(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<MtaStsDto> {
    return this.mtaSts.get(actor, id);
  }

  /** Change the MTA-STS mode. The `_mta-sts` record's id changes with the policy: publish the new value. */
  @Roles('owner', 'org_admin')
  @Put('mta-sts')
  putMtaSts(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: MtaStsInputDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MtaStsDto> {
    return this.mtaSts.update(actor, id, dto, ctx);
  }

  /** DMARC results from the reports other providers sent: sources, alignment, volumes, unknown senders. */
  @Roles(...ALL_ROLES)
  @Get('dmarc')
  dmarc(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: ReportDaysQueryDto): Promise<DmarcSummaryDto> {
    return this.reports.dmarcSummary(actor, id, query.days ?? 30);
  }

  /** The DMARC reports received for this domain, newest first. */
  @Roles(...ALL_ROLES)
  @Get('dmarc/reports')
  dmarcReports(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: ListQueryDto): Promise<DmarcReportListDto> {
    return this.reports.dmarcReports(actor, id, query);
  }

  /** TLS reports: how many connections to this server were secure, and what failed. */
  @Roles(...ALL_ROLES)
  @Get('tls-reports')
  tlsReports(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: ReportDaysQueryDto): Promise<TlsSummaryDto> {
    return this.reports.tlsSummary(actor, id, query.days ?? 30);
  }

  /** What happens to mail that would be refused as spam. */
  @Roles(...ALL_ROLES)
  @Get('quarantine-policy')
  getQuarantinePolicy(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<QuarantinePolicyDto> {
    return this.quarantine.getPolicy(actor, id);
  }

  @Roles('owner', 'org_admin')
  @Put('quarantine-policy')
  putQuarantinePolicy(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: QuarantinePolicyInputDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<QuarantinePolicyDto> {
    return this.quarantine.putPolicy(actor, id, dto, ctx);
  }
}

/** Mail held for review instead of refused as spam. */
@ApiTags('quarantine')
@Controller('quarantine')
export class QuarantineController {
  constructor(private readonly quarantine: QuarantineService) {}

  /** Held mail in the caller's domains, newest first. `status` defaults to held. */
  @Roles(...ALL_ROLES)
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: QuarantineListQueryDto): Promise<QuarantineListDto> {
    return this.quarantine.list(actor, query);
  }

  /** Recipients' review links from the daily summary: what the link is for. */
  @Public()
  @Get('link/:token')
  linkInfo(@Param('token') token: string): Promise<QuarantineLinkDto> {
    return this.quarantine.linkInfo(token);
  }

  /** A recipient delivers a message held for them (when the domain allows it). */
  @Public()
  @Post('link/:token/release')
  @HttpCode(200)
  linkRelease(@Param('token') token: string, @ReqCtx() ctx: RequestContext): Promise<QuarantineLinkResultDto> {
    return this.quarantine.linkAction(token, 'release', ctx);
  }

  /** A recipient deletes a message held for them (when the domain allows it). */
  @Public()
  @Post('link/:token/delete')
  @HttpCode(200)
  linkDelete(@Param('token') token: string, @ReqCtx() ctx: RequestContext): Promise<QuarantineLinkResultDto> {
    return this.quarantine.linkAction(token, 'delete', ctx);
  }

  /** One held message with a few headers and a plain-text preview. */
  @Roles(...ALL_ROLES)
  @Get(':id')
  detail(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<QuarantineDetailDto> {
    return this.quarantine.detail(actor, id);
  }

  /** Deliver the message to its recipients. */
  @Roles(...ALL_ROLES)
  @Post(':id/release')
  @HttpCode(200)
  release(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<QuarantineItemDto> {
    return this.quarantine.release(actor, id, ctx);
  }

  /** Delete the message. Nobody is told; the sender gets no bounce. */
  @Roles(...ALL_ROLES)
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.quarantine.remove(actor, id, ctx);
    return OK;
  }
}

/** Public endpoints Caddy uses to serve MTA-STS policy files. */
@ApiTags('mta-sts')
@Public()
@Controller('mta-sts')
export class MtaStsPublicController {
  constructor(private readonly mtaSts: MtaStsService) {}

  /** Caddy's on-demand TLS check: 200 only for mta-sts.<a domain with MTA-STS on that points here>. */
  @Get('allow')
  async allow(@Query() query: MtaStsAllowQueryDto): Promise<OkDto> {
    if (await this.mtaSts.allowCertificate(query.domain)) return OK;
    throw new ApiError(404, 'not_found', 'No certificate is wanted for that name.');
  }

  /** The policy file for the Host the request was made to (Caddy rewrites /.well-known/mta-sts.txt here). */
  @Get('policy')
  async policy(@Req() req: Request, @Res() res: Response): Promise<void> {
    // Caddy passes the visitor's Host header through unchanged.
    const policy = await this.mtaSts.policyForHost(req.headers.host);
    if (!policy) throw new ApiError(404, 'not_found', 'There is no MTA-STS policy here.');
    // Senders cache the policy by its own max_age; this only spares repeated fetches.
    res.status(200).set('Cache-Control', 'max-age=300').type('text/plain; charset=utf-8').send(policy);
  }
}

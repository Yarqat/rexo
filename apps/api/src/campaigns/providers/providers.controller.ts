import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Actor, clientIp } from '../../auth/actor';
import { CurrentActor, OwnRateLimit, Public, ReqCtx, type RequestContext, Roles } from '../../auth/decorators';
import { IdPipe } from '../../common/id.pipe';
import { CAMPAIGN_ADMIN_ROLES, CAMPAIGN_ROLES } from '../campaigns.controller';
import { PROVIDER_KINDS, PROVIDERS } from './catalog';
import type { RawBodyRequest } from './body.middleware';
import { ProviderEventsService } from './provider-events.service';
import {
  ProviderCatalogDto,
  SendingProviderInputDto,
  SendingProviderTestDto,
  SendingProviderTestInputDto,
  SendThroughDto,
} from './providers.dto';
import { SendingProvidersService } from './providers.service';

/** The providers a sending domain can send through, with their presets and setup steps. */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('campaign-sending-providers')
export class SendingProviderCatalogController {
  @Get()
  catalog(): ProviderCatalogDto {
    return { items: PROVIDER_KINDS.map((kind) => PROVIDERS[kind]) };
  }
}

/**
 * Send through: whether a sending domain's mail leaves from this server or
 * through an outside provider. Credentials are write-only: the answers carry
 * only the last characters of a saved password or key.
 */
@ApiTags('campaigns')
@Roles(...CAMPAIGN_ROLES)
@Controller('sending-domains/:id/send-through')
export class SendThroughController {
  constructor(private readonly service: SendingProvidersService) {}

  @Get()
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<SendThroughDto> {
    return this.service.get(actor, id);
  }

  /** Choose or change the provider. The Postfix routing is applied at once; campaigns from the domain wait until it is. */
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Put()
  put(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: SendingProviderInputDto, @ReqCtx() ctx: RequestContext): Promise<SendThroughDto> {
    return this.service.put(actor, id, dto, ctx);
  }

  /** Back to sending from this server. The provider's credentials are deleted. */
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Delete()
  @HttpCode(200)
  remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<SendThroughDto> {
    return this.service.remove(actor, id, ctx);
  }

  /** Connects, starts TLS, signs in and sends one message; the answer names the step that failed. */
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Post('test')
  @HttpCode(200)
  test(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Body() dto: SendingProviderTestInputDto, @ReqCtx() ctx: RequestContext): Promise<SendingProviderTestDto> {
    return this.service.test(actor, id, dto, ctx);
  }

  /** A new events URL and password. The old URL stops working at once. */
  @Roles(...CAMPAIGN_ADMIN_ROLES)
  @Post('webhook')
  @HttpCode(200)
  rotateWebhook(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<SendThroughDto> {
    return this.service.rotateWebhook(actor, id, ctx);
  }
}

/**
 * The events URL providers post to: /api/v1/public/campaigns/provider-events/<token>.
 * No session; the token and the provider's own check stand in for one.
 * Limited per events URL (and per address for unknown URLs) by the service.
 */
@ApiExcludeController()
@Public()
@OwnRateLimit()
@Controller('public/campaigns/provider-events')
export class ProviderEventsController {
  constructor(private readonly service: ProviderEventsService) {}

  private async run(token: string, req: RawBodyRequest, res: Response, method: 'GET' | 'POST'): Promise<void> {
    const headers: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(req.headers)) headers[name.toLowerCase()] = Array.isArray(value) ? value[0] : value;
    const result = await this.service.handle(token, {
      method,
      raw: req.rawBody ?? Buffer.alloc(0),
      headers,
      query: req.query ?? {},
      ip: clientIp(req),
    });
    if (result.retryAfter) res.setHeader('Retry-After', String(result.retryAfter));
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.status).json(result.body);
  }

  @Post(':token')
  async post(@Param('token') token: string, @Req() req: RawBodyRequest, @Res() res: Response): Promise<void> {
    await this.run(token, req, res, 'POST');
  }

  /** Elastic Email's default; others use it to check the URL answers. */
  @Get(':token')
  async get(@Param('token') token: string, @Req() req: RawBodyRequest, @Res() res: Response): Promise<void> {
    await this.run(token, req, res, 'GET');
  }
}

export const PROVIDER_CONTROLLERS = [SendingProviderCatalogController, SendThroughController, ProviderEventsController];

import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../../auth/actor';
import { CurrentActor, ReqCtx, type RequestContext, Roles } from '../../auth/decorators';
import { IdPipe } from '../../common/id.pipe';
import { OK, OkDto } from '../../common/pagination.dto';
import { EVENT_TYPE_CATALOG } from './event-types';
import {
  CreatedWebhookDto,
  CreateWebhookDto,
  DeliveryDto,
  DeliveryListDto,
  DeliveryListQueryDto,
  EventTypeListDto,
  UpdateWebhookDto,
  WebhookDto,
  WebhookListDto,
  WebhookListQueryDto,
  WebhookSecretDto,
  WebhookTestResultDto,
} from './webhooks.dto';
import { WebhooksService } from './webhooks.service';

/**
 * Signed HTTPS callbacks for events. Owners manage server-wide endpoints
 * (every event) and any organisation's; organisation administrators manage
 * their own organisations' endpoints.
 */
@ApiTags('webhooks')
@Roles('owner', 'org_admin')
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  /** Event types and patterns an endpoint can subscribe to. */
  @Get('event-types')
  eventTypes(): EventTypeListDto {
    return { items: EVENT_TYPE_CATALOG };
  }

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: WebhookListQueryDto): Promise<WebhookListDto> {
    return this.webhooks.list(actor, query);
  }

  /** Add an endpoint. The signing secret is in this response only. */
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateWebhookDto, @ReqCtx() ctx: RequestContext): Promise<CreatedWebhookDto> {
    return this.webhooks.create(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<WebhookDto> {
    return this.webhooks.get(actor, id);
  }

  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateWebhookDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<WebhookDto> {
    return this.webhooks.update(actor, id, dto, ctx);
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.webhooks.remove(actor, id, ctx);
    return OK;
  }

  /** Replace the signing secret. The new one is in this response only; the old one stops at once. */
  @Post(':id/secret')
  @HttpCode(200)
  rotateSecret(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<WebhookSecretDto> {
    return this.webhooks.rotateSecret(actor, id, ctx);
  }

  /** Send a `webhook.test` event now and report the answer. */
  @Post(':id/test')
  @HttpCode(200)
  test(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<WebhookTestResultDto> {
    return this.webhooks.test(actor, id);
  }

  /** Recent deliveries, newest first. */
  @Get(':id/deliveries')
  deliveries(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @Query() query: DeliveryListQueryDto): Promise<DeliveryListDto> {
    return this.webhooks.deliveries(actor, id, query);
  }

  /** Queue one delivery again, now. */
  @Post(':id/deliveries/:deliveryId/resend')
  @HttpCode(200)
  resend(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('deliveryId', IdPipe) deliveryId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DeliveryDto> {
    return this.webhooks.resend(actor, id, deliveryId, ctx);
  }
}

import { Body, Controller, Get, Header, HttpCode, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiExcludeController, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, Public, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { InternalController, type MailboxActor, MailboxUser } from '../internal';
import { DeliveryAgentGuard } from './agent.guard';
import {
  DeliverySettingsDto,
  DeliverySettingsUpdateDto,
  IngestDto,
  IngestResultDto,
  ReadSignalRequestDto,
  ReceiptsDto,
  StatusRequestDto,
  TraceListDto,
  TraceMessageDto,
  TraceQueryDto,
} from './delivery.dto';
import { DeliveryService, PIXEL_GIF } from './delivery.service';

/**
 * Where the Postfix delivery agent reports what happened to each message.
 * Under /api/v1/internal/, so Caddy never lets it be reached from outside;
 * admitted only with the queue agent token (see DeliveryAgentGuard).
 */
@ApiExcludeController()
@Public()
@UseGuards(DeliveryAgentGuard)
@Controller('internal/delivery')
export class DeliveryIngestController {
  constructor(private readonly delivery: DeliveryService) {}

  @Post('ingest')
  @HttpCode(200)
  ingest(@Body() body: IngestDto): Promise<IngestResultDto> {
    return this.delivery.ingest(body.events);
  }
}

/** Webmail's calls for the signed-in mailbox: its own sent messages only. */
@InternalController('delivery')
export class DeliveryInternalController {
  constructor(private readonly delivery: DeliveryService) {}

  /** What webmail may offer in the compose window. */
  @Get('options')
  async options(): Promise<{ readSignalAllowed: boolean }> {
    const settings = await this.delivery.settings();
    return { readSignalAllowed: settings.readSignalAllowed };
  }

  /** Per-recipient delivery state, read receipts and the "opened" signal for these Message-IDs. */
  @Post('status')
  @HttpCode(200)
  status(@MailboxUser() mailbox: MailboxActor, @Body() body: StatusRequestDto) {
    return this.delivery.statusFor(mailbox, body.messageIds);
  }

  /** Read receipts webmail found in the mailbox. */
  @Post('receipts')
  @HttpCode(200)
  receipts(@MailboxUser() mailbox: MailboxActor, @Body() body: ReceiptsDto): Promise<{ recorded: number }> {
    return this.delivery.recordReceipts(mailbox, body.receipts);
  }

  /** The image address for one message's opt-in "opened" signal. */
  @Post('read-signals')
  @HttpCode(201)
  readSignal(@MailboxUser() mailbox: MailboxActor, @Body() body: ReadSignalRequestDto): Promise<{ url: string }> {
    return this.delivery.createReadSignal(mailbox, body.messageId);
  }
}

/**
 * The image behind the opt-in "opened" signal. Public: the recipient's mail
 * app fetches it. Always answers with the same transparent pixel, so it
 * tells nobody whether a token exists.
 */
@ApiTags('delivery')
@Controller('delivery/open')
export class DeliverySignalController {
  constructor(private readonly delivery: DeliveryService) {}

  @Public()
  @ApiExcludeEndpoint()
  @Get(':file')
  @Header('Content-Type', 'image/gif')
  @Header('Cache-Control', 'no-store, max-age=0')
  // Mail apps load it from their own pages, which the API's default same-origin policy would block.
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  async open(@Param('file') file: string, @Res() res: Response): Promise<void> {
    const token = file.replace(/\.gif$/i, '');
    await this.delivery.recordOpen(token).catch(() => undefined);
    res.status(200).end(PIXEL_GIF);
  }
}

/** The admin panel's message trace. Scoped like every other list. */
@ApiTags('delivery')
@Controller('delivery')
export class DeliveryTraceController {
  constructor(private readonly delivery: DeliveryService) {}

  /**
   * Messages Postfix handled, newest first, each with every recipient's
   * latest result. Filter by sender, recipient, Message-ID or queue id.
   * The owner sees every message; other administrators see messages of
   * their organisations and domains.
   */
  @Roles(...ALL_ROLES)
  @Get('messages')
  list(@CurrentActor() actor: Actor, @Query() query: TraceQueryDto): Promise<TraceListDto> {
    return this.delivery.trace(actor, query);
  }

  /** One message with every delivery result for each recipient, oldest first. */
  @Roles(...ALL_ROLES)
  @Get('messages/:id')
  one(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<TraceMessageDto> {
    return this.delivery.traceOne(actor, id);
  }

  /** How long results are kept, and whether webmail offers the "opened" signal. */
  @Roles(...ALL_ROLES)
  @Get('settings')
  settings(): Promise<DeliverySettingsDto> {
    return this.delivery.settings();
  }

  @Roles('owner')
  @Patch('settings')
  updateSettings(
    @CurrentActor() actor: Actor,
    @Body() body: DeliverySettingsUpdateDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DeliverySettingsDto> {
    return this.delivery.updateSettings(actor, body, { ip: ctx.ip, requestId: ctx.requestId });
  }
}

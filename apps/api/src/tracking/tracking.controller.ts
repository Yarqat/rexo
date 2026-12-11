import {
  type ArgumentsHost,
  Body,
  Catch,
  Controller,
  type ExceptionFilter,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { clientIp } from '../auth/actor';
import { Public } from '../auth/decorators';
import { log } from '../common/logger';
import { PIXEL_GIF } from '../delivery/delivery.service';
import { InternalController, type MailboxActor, MailboxUser } from '../internal';
import {
  RegisterTrackingDto,
  type RegisterTrackingResultDto,
  TrackedIdsQueryDto,
  TrackingDetailQueryDto,
  type TrackingOptionsDto,
  TrackingSummaryQueryDto,
} from './tracking.dto';
import { TrackingService, type Visitor } from './tracking.service';

/** Webmail's calls for the signed-in mailbox: only messages it sent itself. */
@InternalController('tracking')
export class TrackingInternalController {
  constructor(private readonly tracking: TrackingService) {}

  /** Which kinds of tracking the owner allows, so webmail can offer them. */
  @Get('options')
  options(): Promise<TrackingOptionsDto> {
    return this.tracking.options();
  }

  /** Registers a message about to be sent; answers with its pixel and link addresses. */
  @Post('messages')
  @HttpCode(201)
  register(@MailboxUser() mailbox: MailboxActor, @Body() body: RegisterTrackingDto): Promise<RegisterTrackingResultDto> {
    return this.tracking.register(mailbox, body);
  }

  /** Counts for the Sent list. */
  @Get()
  summaries(@MailboxUser() mailbox: MailboxActor, @Query() query: TrackingSummaryQueryDto) {
    return this.tracking.summaries(mailbox, query.messageIds);
  }

  /** One message: counts, links and the latest events. */
  @Get('message')
  detail(@MailboxUser() mailbox: MailboxActor, @Query() query: TrackingDetailQueryDto) {
    return this.tracking.detail(mailbox, query.messageId);
  }

  /** The mailbox's tracked Message-IDs, newest first. */
  @Get('ids')
  ids(@MailboxUser() mailbox: MailboxActor, @Query() query: TrackedIdsQueryDto) {
    return this.tracking.trackedIds(mailbox, query.limit);
  }
}

function setPixelHeaders(res: Response): void {
  res.setHeader('Content-Type', 'image/gif');
  res.setHeader('Content-Length', String(PIXEL_GIF.length));
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  // Mail apps load it from their own pages, which the API's default same-origin policy would block.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}

/**
 * Whatever goes wrong before or inside the open handler (the per-address
 * rate limit included), the answer is the same pixel.
 */
@Catch()
export class PixelFilter implements ExceptionFilter {
  catch(_exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;
    setPixelHeaders(res);
    res.status(200).end(PIXEL_GIF);
  }
}

const NOT_FOUND_BODY = 'This link is not valid or has expired.\n';

function visitorOf(req: Request): Visitor {
  const ua = req.headers['user-agent'];
  return { ip: clientIp(req), userAgent: typeof ua === 'string' ? ua : '' };
}

/**
 * The public tracking addresses, /t/o/<token> and /t/c/<token> (Caddy maps
 * them onto /api/v1/t/...). Neither reads the query string, so nothing a
 * visitor adds is ever reflected or followed.
 */
@ApiExcludeController()
@Public()
@Controller('t')
export class TrackingPublicController {
  constructor(private readonly tracking: TrackingService) {}

  /** Always the same transparent pixel; the open is recorded afterwards, if the token is real. */
  @Get('o/:token')
  @UseFilters(PixelFilter)
  open(@Param('token') token: string, @Req() req: Request, @Res() res: Response): void {
    setPixelHeaders(res);
    res.status(200).end(PIXEL_GIF);
    if (req.method !== 'GET') return;
    const visitor = visitorOf(req);
    void this.tracking.recordOpen(token.replace(/\.gif$/i, ''), visitor).catch((err: unknown) => {
      log('warn', 'Could not record an open.', { err });
    });
  }

  /** A redirect to the address recorded at send time, or the same 404 for every other token. */
  @Get('c/:token')
  async click(@Param('token') token: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    // Link checkers often ask with HEAD first; only a real GET counts as a click.
    const url = await this.tracking.resolveClick(token, req.method === 'GET' ? visitorOf(req) : null);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (!url) {
      res.status(404).type('text/plain; charset=utf-8').send(NOT_FOUND_BODY);
      return;
    }
    res.setHeader('Location', url);
    res.status(302).end();
  }
}

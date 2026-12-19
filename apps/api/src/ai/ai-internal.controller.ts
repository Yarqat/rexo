import { Body, Get, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { RexoRequest } from '../auth/actor';
import { InternalController, type MailboxActor, MailboxUser } from '../internal';
import { DraftRequestDto } from './ai.dto';
import { type AiStatus, AiDraftService, type DraftEvent } from './ai-draft.service';

/**
 * Webmail's AI drafting calls, for the signed-in mailbox:
 *   GET  /api/v1/internal/ai/status  whether AI is on for the mailbox's domain, and its saved answers
 *   POST /api/v1/internal/ai/draft   streams a draft as newline-delimited JSON
 */
@InternalController('ai')
export class AiInternalController {
  constructor(private readonly drafts: AiDraftService) {}

  @Get('status')
  status(@MailboxUser() mailbox: MailboxActor): Promise<AiStatus> {
    return this.drafts.status(mailbox);
  }

  /**
   * Refusals that can be known in advance (switched off, limits) are plain
   * HTTP errors. Once the provider is called the answer is 200 and each line
   * is one event: `text` pieces, then `done` or `error`.
   */
  @Post('draft')
  async draft(@MailboxUser() mailbox: MailboxActor, @Body() dto: DraftRequestDto, @Req() req: RexoRequest, @Res() res: Response): Promise<void> {
    const run = await this.drafts.prepare(mailbox, dto);
    const abort = new AbortController();
    // Webmail closes the connection when the person presses Cancel.
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Request-Id', req.requestId);
    res.flushHeaders();
    await run({
      signal: abort.signal,
      write: (event: DraftEvent) => {
        if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(event)}\n`);
      },
    });
    if (!res.writableEnded) res.end();
  }
}

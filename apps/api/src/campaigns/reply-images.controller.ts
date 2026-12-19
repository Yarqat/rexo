import { Get, Post, Query, Req } from '@nestjs/common';
import type { RexoRequest } from '../auth/actor';
import { ReqCtx, type RequestContext } from '../auth/decorators';
import { InternalController, MailboxUser, type MailboxActor } from '../internal';
import { CampaignImageDto, UploadImageQueryDto } from './images.dto';
import { CampaignImagesService } from './images.service';

/**
 * Pictures for a designed automatic reply, for webmail. They are hosted
 * like campaign pictures, at an unguessable public address, because the
 * reply goes to people outside who must be able to load them.
 */
@InternalController('reply-images')
export class ReplyImagesController {
  constructor(private readonly images: CampaignImagesService) {}

  /** The mailbox's own pictures, newest first. */
  @Get()
  async list(@MailboxUser() mailbox: MailboxActor): Promise<{ items: CampaignImageDto[] }> {
    return { items: await this.images.listForMailbox(mailbox) };
  }

  /** The file itself is the body (PNG, JPEG, GIF or WebP, at most 2 MB). The same picture again returns the first upload. */
  @Post()
  upload(@MailboxUser() mailbox: MailboxActor, @Query() query: UploadImageQueryDto, @Req() req: RexoRequest, @ReqCtx() ctx: RequestContext): Promise<CampaignImageDto> {
    return this.images.uploadForMailbox(mailbox, req.body, query.fileName, ctx);
  }
}

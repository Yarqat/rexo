import { Body, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ReqCtx, type RequestContext } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import { InternalController, MailboxUser } from '../internal/decorators';
import type { MailboxActor } from '../internal/mailbox-actor';
import { DelegationService } from './delegation.service';
import { GroupsService } from './groups.service';
import { SharingInternalService } from './sharing-internal.service';
import {
  AccessibleMailboxListDto,
  AddDelegateDto,
  DelegateDto,
  DelegateListDto,
  IdentityListDto,
  ModerationQueueDto,
  UpdateDelegateDto,
} from './sharing.dto';

/** Webmail's view of sharing, for the signed-in mailbox: /api/v1/internal/sharing/*. */
@InternalController('sharing')
export class SharingInternalController {
  constructor(
    private readonly sharing: SharingInternalService,
    private readonly delegation: DelegationService,
    private readonly groups: GroupsService,
  ) {}

  /** Addresses the mailbox may put in From, and how (own, alias, send as, on behalf). */
  @Get('identities')
  async identities(@MailboxUser() mailbox: MailboxActor): Promise<IdentityListDto> {
    return { items: await this.sharing.identities(mailbox) };
  }

  /** Shared mailboxes and colleagues' mailboxes the person can open. */
  @Get('mailboxes')
  async mailboxes(@MailboxUser() mailbox: MailboxActor): Promise<AccessibleMailboxListDto> {
    return { items: await this.sharing.accessible(mailbox) };
  }

  @Get('delegates')
  async delegates(@MailboxUser() mailbox: MailboxActor): Promise<DelegateListDto> {
    return { items: await this.delegation.list(await this.delegation.ownerForMailbox(mailbox)) };
  }

  @Post('delegates')
  async addDelegate(@MailboxUser() mailbox: MailboxActor, @Body() dto: AddDelegateDto, @ReqCtx() ctx: RequestContext): Promise<DelegateDto> {
    const owner = await this.delegation.ownerForMailbox(mailbox);
    return this.delegation.add(owner, dto, { mailbox: mailbox.address }, ctx);
  }

  @Patch('delegates/:mailboxId')
  async updateDelegate(
    @MailboxUser() mailbox: MailboxActor,
    @Param('mailboxId', IdPipe) delegateId: string,
    @Body() dto: UpdateDelegateDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DelegateDto> {
    const owner = await this.delegation.ownerForMailbox(mailbox);
    return this.delegation.update(owner, delegateId, dto, { mailbox: mailbox.address }, ctx);
  }

  @Delete('delegates/:mailboxId')
  @HttpCode(200)
  async removeDelegate(
    @MailboxUser() mailbox: MailboxActor,
    @Param('mailboxId', IdPipe) delegateId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    const owner = await this.delegation.ownerForMailbox(mailbox);
    await this.delegation.remove(owner, delegateId, { mailbox: mailbox.address }, ctx);
    return OK;
  }

  /** Held messages for the groups this mailbox moderates. Empty lists when it moderates none. */
  @Get('moderation')
  moderation(@MailboxUser() mailbox: MailboxActor): Promise<ModerationQueueDto> {
    return this.sharing.moderationQueue(mailbox);
  }

  @Post('moderation/:groupId/:queueId/release')
  @HttpCode(200)
  async release(
    @MailboxUser() mailbox: MailboxActor,
    @Param('groupId', IdPipe) groupId: string,
    @Param('queueId') queueId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    const group = await this.sharing.moderatedGroup(mailbox, groupId);
    await this.groups.decide(group, queueId, 'release', { mailbox: mailbox.address }, ctx);
    return OK;
  }

  @Delete('moderation/:groupId/:queueId')
  @HttpCode(200)
  async decline(
    @MailboxUser() mailbox: MailboxActor,
    @Param('groupId', IdPipe) groupId: string,
    @Param('queueId') queueId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    const group = await this.sharing.moderatedGroup(mailbox, groupId);
    await this.groups.decide(group, queueId, 'decline', { mailbox: mailbox.address }, ctx);
    return OK;
  }
}

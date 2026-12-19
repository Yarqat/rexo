import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import {
  CreateMailboxDto,
  DeletedMailboxDto,
  MailboxDto,
  MailboxListDto,
  MailboxListQueryDto,
  SetMailboxPasswordDto,
  UpdateMailboxDto,
} from './mailboxes.dto';
import { MailboxesService } from './mailboxes.service';

@ApiTags('mailboxes')
@Roles(...ALL_ROLES)
@Controller('mailboxes')
export class MailboxesController {
  constructor(private readonly mailboxes: MailboxesService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: MailboxListQueryDto): Promise<MailboxListDto> {
    return this.mailboxes.list(actor, query);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateMailboxDto, @ReqCtx() ctx: RequestContext): Promise<MailboxDto> {
    return this.mailboxes.create(actor, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<MailboxDto> {
    return this.mailboxes.get(actor, id);
  }

  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateMailboxDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MailboxDto> {
    return this.mailboxes.update(actor, id, dto, ctx);
  }

  /**
   * Delete the mailbox. It can no longer sign in or receive mail, but its
   * mail stays on the server's disk: the response and the audit log give the
   * folder (`maildir`, under /var/vmail) so an operator can archive or remove it.
   */
  @Delete(':id')
  @HttpCode(200)
  remove(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<DeletedMailboxDto> {
    return this.mailboxes.remove(actor, id, ctx);
  }

  /**
   * Set a new password for the mailbox. A mailbox with encrypted storage
   * needs `confirmAddress` (its address): its encrypted mail stays locked
   * until the person enters their recovery key in webmail.
   */
  @Post(':id/password')
  @HttpCode(200)
  async password(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: SetMailboxPasswordDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.mailboxes.setPassword(actor, id, dto.password, ctx, dto.confirmAddress);
    return OK;
  }
}

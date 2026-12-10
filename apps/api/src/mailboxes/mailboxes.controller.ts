import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import {
  CreateMailboxDto,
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

  /** Delete the mailbox. Its stored mail is not removed from disk by this call. */
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.mailboxes.remove(actor, id, ctx);
    return OK;
  }

  /** Set a new password for the mailbox. */
  @Post(':id/password')
  @HttpCode(200)
  async password(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: SetMailboxPasswordDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.mailboxes.setPassword(actor, id, dto.password, ctx);
    return OK;
  }
}

import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import { AliasDto, AliasListDto, AliasListQueryDto, CreateAliasDto } from './aliases.dto';
import { AliasesService } from './aliases.service';

@ApiTags('aliases')
@Roles(...ALL_ROLES)
@Controller('aliases')
export class AliasesController {
  constructor(private readonly aliases: AliasesService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: AliasListQueryDto): Promise<AliasListDto> {
    return this.aliases.list(actor, query);
  }

  /**
   * Create an alias. A destination on one of the organisation's own domains
   * must be an existing mailbox or alias there (422 `destination_not_found`
   * otherwise). Any other address is forwarding to another server: allowed
   * when the organisation has "Allow forwarding to other servers" switched on
   * (`PATCH /organizations/:id/mail-settings`), refused with 422
   * `forwarding_disabled` when it is off. Forwarded mail is sent with a
   * rewritten sender (SRS) so it passes SPF. A catch-all may only deliver to
   * a mailbox in the organisation (422 `catch_all_needs_mailbox` for an
   * alias, 422 `destination_not_local` for anything else). An address on the
   * server's own host name gets 422 `destination_not_allowed`. Loops are
   * refused with 400 `alias_loop`, and a catch-all with 400
   * `catch_all_disabled` unless the domain allows it.
   */
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateAliasDto, @ReqCtx() ctx: RequestContext): Promise<AliasDto> {
    return this.aliases.create(actor, dto, ctx);
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.aliases.remove(actor, id, ctx);
    return OK;
  }
}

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
   * Create an alias. Every destination must be an existing mailbox or alias in
   * the same organisation as the alias, and a catch-all may only deliver to a
   * mailbox there. Forwarding to addresses on other servers arrives in a later
   * release (it needs sender rewriting so forwarded mail passes SPF); until
   * then such destinations are refused with 422 `destination_not_local`. An
   * address in this organisation that does not exist yet gets 422
   * `destination_not_found`, and a catch-all pointed at an alias gets 422
   * `catch_all_needs_mailbox`. Loops are refused with 400 `alias_loop`, and a
   * catch-all with 400 `catch_all_disabled` unless the domain allows it.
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

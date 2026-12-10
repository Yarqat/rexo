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

  /** Create an alias. Loops are refused, and so is a catch-all unless the domain allows it. */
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

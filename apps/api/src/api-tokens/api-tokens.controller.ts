import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { Authenticated, AuthRateLimit, CurrentActor, ReqCtx, type RequestContext, SessionOnly } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { ListQueryDto, OK, OkDto } from '../common/pagination.dto';
import { ApiTokenListDto, CreateApiTokenDto, CreatedApiTokenDto } from './api-tokens.dto';
import { ApiTokensService } from './api-tokens.service';

// Not open to an account with campaign access only (no @OwnAccount): API
// tokens never carry campaign access (see AccessGuard).
@ApiTags('api-tokens')
@Authenticated()
@Controller('api-tokens')
export class ApiTokensController {
  constructor(private readonly tokens: ApiTokensService) {}

  /** The caller's own API tokens. Token values are never listed. */
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListQueryDto): Promise<ApiTokenListDto> {
    return this.tokens.list(actor, query);
  }

  /**
   * Create a token that acts with the caller's roles. Needs the caller's
   * `currentPassword`. The value is in this response only. Must be done from
   * the admin panel: a token cannot mint tokens.
   */
  @SessionOnly()
  @AuthRateLimit()
  @Post()
  create(
    @CurrentActor() actor: Actor,
    @Body() dto: CreateApiTokenDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<CreatedApiTokenDto> {
    return this.tokens.create(actor, dto, ctx);
  }

  /** Delete one of the caller's own tokens. Other administrators' tokens: DELETE /admins/{id}/api-tokens/{tokenId}. */
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.tokens.remove(actor, id, ctx);
    return OK;
  }
}

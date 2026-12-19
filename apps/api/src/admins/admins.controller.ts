import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { Authenticated, CurrentActor, OwnAccount, ReqCtx, type RequestContext, Roles, SessionOnly } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { ListQueryDto, OK, OkDto } from '../common/pagination.dto';
import { ApiTokenListDto } from '../api-tokens/api-tokens.dto';
import { AdminDto, AdminListDto, CreateAdminDto, PasswordResetLinkDto, SignedOutDto, UpdateAdminDto } from './admins.dto';
import { AdminsService } from './admins.service';

@ApiTags('admins')
@Controller('admins')
export class AdminsController {
  constructor(private readonly admins: AdminsService) {}

  /** Administrators the caller may manage. */
  @Roles('owner', 'org_admin')
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListQueryDto): Promise<AdminListDto> {
    return this.admins.list(actor, query);
  }

  /** Add an administrator with one or more roles. */
  @Roles('owner', 'org_admin')
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateAdminDto, @ReqCtx() ctx: RequestContext): Promise<AdminDto> {
    return this.admins.create(actor, dto, ctx);
  }

  /**
   * An administrator's API tokens (never the token values). Owners see
   * everyone's; an organisation's administrator sees those of the
   * administrators they manage.
   */
  @Roles('owner', 'org_admin')
  @Get(':id/api-tokens')
  listTokens(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Query() query: ListQueryDto,
  ): Promise<ApiTokenListDto> {
    return this.admins.listTokens(actor, id, query);
  }

  /** Revoke one of an administrator's API tokens. It stops working at once. */
  @Roles('owner', 'org_admin')
  @Delete(':id/api-tokens/:tokenId')
  @HttpCode(200)
  async removeToken(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Param('tokenId', IdPipe) tokenId: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.admins.removeToken(actor, id, tokenId, ctx);
    return OK;
  }

  /**
   * Change an administrator. Anyone may change their own name, and their own
   * password or email address with `currentPassword`; only an owner may
   * change someone else's email address; everything else needs owner or
   * org_admin. Changing someone else's password, email address, roles,
   * disabled state or two-step sign-in also ends their sessions and deletes
   * their API tokens.
   */
  @Authenticated()
  @OwnAccount()
  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateAdminDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<AdminDto> {
    return this.admins.update(actor, id, dto, ctx);
  }

  /**
   * Make a one-time link with which the administrator chooses a new password
   * themselves, for someone who forgot theirs. It works once, for 24 hours;
   * a new link replaces an unused earlier one. Their current password keeps
   * working until the link is used, which signs them out everywhere. Not for
   * your own account, an account that signs in with its mailbox, or one that
   * is turned off. Owners may make one for anyone; an organisation's
   * administrator for the administrators they manage. Browser sessions only.
   */
  @Roles('owner', 'org_admin')
  @SessionOnly()
  @Post(':id/password-reset-link')
  @HttpCode(200)
  createResetLink(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<PasswordResetLinkDto> {
    return this.admins.createResetLink(actor, id, ctx);
  }

  /** End every session of the administrator at once. Their API tokens are kept. Not for your own account. */
  @Roles('owner', 'org_admin')
  @Post(':id/sign-out')
  @HttpCode(200)
  signOutEverywhere(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<SignedOutDto> {
    return this.admins.signOutEverywhere(actor, id, ctx);
  }

  @Roles('owner', 'org_admin')
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.admins.remove(actor, id, ctx);
    return OK;
  }
}

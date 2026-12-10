import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { Authenticated, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { ListQueryDto, OK, OkDto } from '../common/pagination.dto';
import { AdminDto, AdminListDto, CreateAdminDto, UpdateAdminDto } from './admins.dto';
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
   * Change an administrator. Anyone may change their own name and password
   * (with `currentPassword`); everything else needs owner or org_admin.
   */
  @Authenticated()
  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateAdminDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<AdminDto> {
    return this.admins.update(actor, id, dto, ctx);
  }

  @Roles('owner', 'org_admin')
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.admins.remove(actor, id, ctx);
    return OK;
  }
}

import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { ListQueryDto, OK, OkDto } from '../common/pagination.dto';
import {
  CreateOrganizationDto,
  OrganizationDto,
  OrganizationListDto,
  UpdateOrganizationDto,
} from './organizations.dto';
import { OrganizationsService } from './organizations.service';

@ApiTags('organizations')
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  /** Organisations the caller administers. */
  @Roles(...ALL_ROLES)
  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: ListQueryDto): Promise<OrganizationListDto> {
    return this.organizations.list(actor, query);
  }

  /** Add an organisation. Owner only. */
  @Roles('owner')
  @Post()
  create(
    @CurrentActor() actor: Actor,
    @Body() dto: CreateOrganizationDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OrganizationDto> {
    return this.organizations.create(actor, dto, ctx);
  }

  @Roles(...ALL_ROLES)
  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<OrganizationDto> {
    return this.organizations.get(actor, id);
  }

  /** Rename, or (owner only) suspend or restore an organisation. */
  @Roles('owner', 'org_admin')
  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateOrganizationDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OrganizationDto> {
    return this.organizations.update(actor, id, dto, ctx);
  }

  /** Delete an empty organisation. Owner only. */
  @Roles('owner')
  @Delete(':id')
  @HttpCode(200)
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @ReqCtx() ctx: RequestContext,
  ): Promise<OkDto> {
    await this.organizations.remove(actor, id, ctx);
    return OK;
  }
}

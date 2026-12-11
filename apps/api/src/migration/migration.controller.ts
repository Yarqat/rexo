import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Actor } from '../auth/actor';
import { ALL_ROLES, CurrentActor, ReqCtx, type RequestContext, Roles } from '../auth/decorators';
import { IdPipe } from '../common/id.pipe';
import { OK, OkDto } from '../common/pagination.dto';
import {
  BulkMigrationDto,
  BulkResultDto,
  CreateMigrationDto,
  MigrationDto,
  MigrationListDto,
  MigrationListQueryDto,
  MigrationSettingsDto,
  MigrationSettingsUpdateDto,
  MigrationTestResultDto,
  RunMigrationDto,
  TestMigrationDto,
  UpdateMigrationDto,
} from './migration.dto';
import { MigrationService } from './migration.service';
import { PROVIDER_PRESETS, type ProviderPreset } from './presets';

/**
 * Moving mail in from another provider. Every administrator role may move
 * mail into the mailboxes it manages; the old server's password is stored
 * encrypted, never returned, and deleted when the migration is finished.
 */
@ApiTags('migrations')
@Roles(...ALL_ROLES)
@Controller('migrations')
export class MigrationController {
  constructor(private readonly migrations: MigrationService) {}

  /** Ready-made settings for common providers: server, port, notes about app passwords, folder rules. */
  @Get('providers')
  providers(): ProviderPreset[] {
    return PROVIDER_PRESETS;
  }

  /** Who may move their own mail in from webmail, per organisation. */
  @Get('settings')
  @Roles('owner', 'org_admin')
  settings(@CurrentActor() actor: Actor): Promise<MigrationSettingsDto[]> {
    return this.migrations.settings(actor);
  }

  @Put('settings/:organizationId')
  @Roles('owner', 'org_admin')
  updateSettings(
    @CurrentActor() actor: Actor,
    @Param('organizationId', IdPipe) organizationId: string,
    @Body() dto: MigrationSettingsUpdateDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MigrationSettingsDto> {
    return this.migrations.updateSettings(actor, organizationId, dto.allowSelfService, ctx);
  }

  /** Signs in to the old server and lists its folders, without copying anything. */
  @Post('test')
  @HttpCode(200)
  test(@CurrentActor() actor: Actor, @Body() dto: TestMigrationDto): Promise<MigrationTestResultDto> {
    return this.migrations.test({ kind: 'admin', actor }, dto.mailboxId, dto.source);
  }

  /** Many mailboxes at once from CSV. All lines are checked first; nothing is created unless every line is good. */
  @Post('bulk')
  @HttpCode(200)
  bulk(@CurrentActor() actor: Actor, @Body() dto: BulkMigrationDto, @ReqCtx() ctx: RequestContext): Promise<BulkResultDto> {
    return this.migrations.bulk(actor, dto, ctx);
  }

  @Get()
  list(@CurrentActor() actor: Actor, @Query() query: MigrationListQueryDto): Promise<MigrationListDto> {
    return this.migrations.list({ kind: 'admin', actor }, query);
  }

  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: CreateMigrationDto, @ReqCtx() ctx: RequestContext): Promise<MigrationDto> {
    return this.migrations.create({ kind: 'admin', actor }, dto, ctx);
  }

  @Get(':id')
  get(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string): Promise<MigrationDto> {
    return this.migrations.get({ kind: 'admin', actor }, id);
  }

  /** New user name or password for the old server, or new folder rules. */
  @Patch(':id')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: UpdateMigrationDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MigrationDto> {
    return this.migrations.update({ kind: 'admin', actor }, id, dto, ctx);
  }

  /** Copy again: fetches only what arrived at the old provider since the last copy. */
  @Post(':id/run')
  @HttpCode(200)
  run(
    @CurrentActor() actor: Actor,
    @Param('id', IdPipe) id: string,
    @Body() dto: RunMigrationDto,
    @ReqCtx() ctx: RequestContext,
  ): Promise<MigrationDto> {
    return this.migrations.run({ kind: 'admin', actor }, id, dto.final === true, ctx);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<MigrationDto> {
    return this.migrations.cancel({ kind: 'admin', actor }, id, ctx);
  }

  /** The move is done: deletes the old server's password. Copied mail stays. */
  @Post(':id/finish')
  @HttpCode(200)
  finish(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<MigrationDto> {
    return this.migrations.finish({ kind: 'admin', actor }, id, ctx);
  }

  /** Removes the migration and its stored password. Mail already copied stays in the mailbox. */
  @Delete(':id')
  @HttpCode(200)
  async remove(@CurrentActor() actor: Actor, @Param('id', IdPipe) id: string, @ReqCtx() ctx: RequestContext): Promise<OkDto> {
    await this.migrations.remove({ kind: 'admin', actor }, id, ctx);
    return OK;
  }
}
